import { NextRequest, NextResponse } from "next/server";
import { createHash } from "node:crypto";
import { HMRC_CONFIG } from "@/config/hmrc";
import { pool } from "@/lib/db";
import { isIsoDate, isUuid } from "@/lib/digitalRecords";
import { getRecordUser, logRecordRouteError } from "@/lib/digitalRecordsServer";
import { mapSelfEmploymentQuarterlyRecords, parseQuarterlyAdjustments, type QuarterlyAdjustment } from "@/lib/selfEmploymentQuarterlyRecords";
import { isQuarterlyReportingRange } from "@/lib/quarterlyReportingPeriod";
import { SELF_EMPLOYMENT_QUARTERLY_TOTALS_SQL } from "@/lib/selfEmploymentQuarterlyRecordsServer";
import { mapPropertyQuarterlyRecords, parsePropertyExtras, type PropertyExtra } from "@/lib/propertyQuarterlyRecords";
import { PROPERTY_QUARTERLY_TOTALS_SQL } from "@/lib/propertyQuarterlyRecordsServer";
import { tryAcquireSubmissionSlot } from "@/lib/recordSubmissionGuard";
import { isDetailsResponse } from "@/app/api/utils/foreignPropertyDetailsValidation";
import { getCurrentHmrcAccessToken, markCurrentHmrcAuthorizationRequired } from "@/lib/hmrcTokens";
import { buildFraudPreventionHeaders } from "@/app/api/utils/buildFraudPreventionHeaders";
import { isFraudClientData } from "@/app/api/utils/hmrcFraudValidation";
import {
  hmrcErrorResponse, isValidBusinessId, isValidNino, isValidTaxYear,
  isRecord, readHmrcBody, readJsonRecord, safeHmrcCorrelationId,
} from "@/app/api/utils/hmrcValidation";

export async function POST(request: NextRequest) {
  const auth = await getRecordUser();
  if (!auth.ok) return auth.response;
  const parsed = await readJsonRecord(request);
  if (!parsed.ok) return NextResponse.json({ error: parsed.error }, { status: 400 });
  const { submissionId, fingerprint, nino, businessId, taxYear, fromDate, toDate, clientData } = parsed.value;
  const businessType = parsed.value.businessType ?? "self-employment";
  if (!isUuid(submissionId) || typeof fingerprint !== "string" || !/^[a-f0-9]{64}$/.test(fingerprint)
    || !isValidNino(nino) || !isValidBusinessId(businessId) || !isValidTaxYear(taxYear)
    || !isIsoDate(fromDate) || !isIsoDate(toDate)
    || !isQuarterlyReportingRange(taxYear, fromDate, toDate)
    || !isFraudClientData(clientData)
    || (businessType !== "self-employment" && businessType !== "uk-property" && businessType !== "foreign-property")
    || (businessType === "self-employment" && parsed.value.extras !== undefined)
    || (businessType !== "self-employment" && (Number(taxYear.slice(0, 4)) < 2025 || parsed.value.adjustments !== undefined))
    || parsed.value.confirm !== true
    || Object.keys(parsed.value).some((key) => ![
      "submissionId", "fingerprint", "nino", "businessId", "businessType", "taxYear", "fromDate", "toDate", "clientData", "extras", "adjustments", "confirm",
    ].includes(key))) {
    return NextResponse.json({ error: "Submission details are invalid" }, { status: 400 });
  }
  let extras: PropertyExtra[] = [];
  let adjustments: QuarterlyAdjustment[] = [];
  if (businessType !== "self-employment") {
    const parsedExtras = parsePropertyExtras(parsed.value.extras, businessType, Number(taxYear.slice(0, 4)));
    if (!parsedExtras.ok) return NextResponse.json({ error: parsedExtras.error }, { status: 400 });
    extras = parsedExtras.extras;
  } else {
    const parsedAdjustments = parseQuarterlyAdjustments(parsed.value.adjustments, Number(taxYear.slice(0, 4)));
    if (!parsedAdjustments.ok) return NextResponse.json({ error: parsedAdjustments.error }, { status: 400 });
    adjustments = parsedAdjustments.adjustments;
  }

  let fraudHeaders: Record<string, string>;
  let token: string;
  try {
    fraudHeaders = await buildFraudPreventionHeaders(clientData, request);
    const tokenResult = await getCurrentHmrcAccessToken();
    if (!tokenResult.ok) return NextResponse.json({ error: tokenResult.error }, { status: tokenResult.status });
    token = tokenResult.accessToken;
  } catch (error) {
    await logRecordRouteError("quarterly submission preparation", error);
    return NextResponse.json({ error: "Unable to prepare the submission" }, { status: 500 });
  }

  let verifiedProperties: Map<string, string> | undefined;
  if (businessType === "foreign-property" && Number(taxYear.slice(0, 4)) >= 2026) {
    try {
      const ownership = await pool.query(
        `SELECT id FROM public.record_businesses WHERE user_id = $1 AND hmrc_business_id = $2
         AND type_of_business = 'foreign-property' AND is_active = true`,
        [auth.userId, businessId],
      );
      if (!ownership.rows[0]) return NextResponse.json({ error: "Active foreign-property business not found for this account" }, { status: 404 });
      const response = await fetch(
        `${HMRC_CONFIG.testApiUrl}/individuals/business/property/foreign/${nino}/${businessId}/details/${taxYear}`,
        { method: "GET", headers: { Accept: "application/vnd.hmrc.6.0+json", Authorization: `Bearer ${token}`, ...fraudHeaders, "Gov-Test-Scenario": "STATEFUL" }, signal: AbortSignal.timeout(60000) },
      );
      const body = readHmrcBody(await response.text());
      if (!response.ok) return hmrcErrorResponse(
        response.status, body, "foreign property verification", [nino, businessId, token],
        response.headers.get("X-CorrelationId"), markCurrentHmrcAuthorizationRequired,
      );
      if (response.status !== 200 || !isDetailsResponse(body)) {
        return NextResponse.json({ error: "HMRC returned unexpected foreign property details." }, { status: 502 });
      }
      verifiedProperties = new Map(body.foreignPropertyDetails.map((property) => [property.propertyId.toLowerCase(), property.countryCode]));
      if (verifiedProperties.size !== body.foreignPropertyDetails.length) {
        return NextResponse.json({ error: "HMRC returned duplicate foreign property IDs." }, { status: 502 });
      }
    } catch (error) {
      await logRecordRouteError("foreign property verification", error);
      return NextResponse.json({ error: "Unable to verify foreign property IDs with HMRC" }, { status: 502 });
    }
  }

  const releaseSlot = tryAcquireSubmissionSlot();
  if (!releaseSlot) {
    return NextResponse.json({ error: "Submission service is busy. Please try again." }, { status: 503 });
  }
  let client;
  let guard;
  try {
    client = await pool.connect();
    guard = await pool.connect();
  } catch (error) {
    client?.release();
    releaseSlot();
    await logRecordRouteError("quarterly submission connection", error);
    return NextResponse.json({ error: "Unable to prepare the submission" }, { status: 500 });
  }
  let guardTransaction = false;
  let inTransaction = false;
  let snapshotCreated = false;
  let dataBroken = false;
  const abortOnGuardError = new AbortController();
  const onGuardError = () => abortOnGuardError.abort();
  guard.on("error", onGuardError);
  const requestKey = createHash("sha256").update(JSON.stringify([
    nino, businessId, taxYear, fromDate, toDate, fingerprint,
    ...(businessType === "self-employment" ? [] : [businessType]),
  ])).digest("hex");
  try {
    // A separate transaction pins the advisory lock through the request,
    // including on Supabase's transaction pooler. The data transaction must
    // commit the pending snapshot before any HMRC request is made.
    await guard.query("BEGIN");
    guardTransaction = true;
    const lock = await guard.query(
      "SELECT pg_try_advisory_xact_lock(hashtext($1), hashtext($2)) AS acquired",
      [auth.userId, `${businessId}:${taxYear}`],
    );
    if (!lock.rows[0]?.acquired) {
      return NextResponse.json({ error: "Another submission for this business and tax year is in progress" }, { status: 409 });
    }
    await client.query("BEGIN ISOLATION LEVEL REPEATABLE READ");
    inTransaction = true;
    const previous = await client.query(
      `SELECT outcome, hmrc_response->>'requestKey' AS "requestKey"
       FROM public.record_submission_snapshots WHERE id = $1 AND user_id = $2`,
      [submissionId, auth.userId],
    );
    if (previous.rows[0]) {
      await client.query("ROLLBACK");
      inTransaction = false;
      return previous.rows[0].outcome === "succeeded" && previous.rows[0].requestKey === requestKey
        ? NextResponse.json({ success: true, submissionId, previouslySubmitted: true })
        : NextResponse.json({ error: "This submission ID has already been used. Check its recorded outcome before retrying.", submissionId }, { status: 409 });
    }
    const totals = await client.query(
      businessType === "self-employment" ? SELF_EMPLOYMENT_QUARTERLY_TOTALS_SQL : PROPERTY_QUARTERLY_TOTALS_SQL,
      [auth.userId, businessId, fromDate, toDate, ...(businessType === "self-employment" ? [] : [businessType])],
    );
    if (!totals.rows[0]) {
      await client.query("ROLLBACK");
      inTransaction = false;
      return NextResponse.json({ error: "Active business not found for this account" }, { status: 404 });
    }
    const recordBusinessId = totals.rows[0].recordBusinessId;
    const unresolved = await client.query(
      `SELECT id FROM public.record_submission_snapshots
       WHERE user_id = $1 AND record_business_id = $2 AND tax_year = $3
         AND outcome IN ('pending', 'unknown')
         AND hmrc_response->'reconciliation' IS NULL
       UNION ALL
       SELECT id FROM public.bsas_adjustment_submissions
       WHERE user_id = $1 AND record_business_id = $2 AND tax_year = $3
         AND outcome IN ('pending', 'unknown')
         AND hmrc_response->'reconciliation' IS NULL
       UNION ALL
       SELECT id FROM public.record_accounting_type_submissions
       WHERE user_id = $1 AND record_business_id = $2 AND tax_year = $3
         AND outcome IN ('pending', 'unknown')
         AND hmrc_response->'reconciliation' IS NULL
       UNION ALL
       SELECT id FROM public.record_quarterly_type_submissions
       WHERE user_id = $1 AND record_business_id = $2 AND tax_year = $3
         AND outcome IN ('pending', 'unknown')
         AND hmrc_response->'reconciliation' IS NULL
       UNION ALL
       SELECT id FROM public.record_annual_submissions
       WHERE user_id = $1 AND record_business_id = $2 AND tax_year = $3
         AND outcome IN ('pending', 'unknown')
         AND hmrc_response->'reconciliation' IS NULL LIMIT 1`,
      [auth.userId, recordBusinessId, taxYear],
    );
    if (unresolved.rows[0]) {
      await client.query("ROLLBACK");
      inTransaction = false;
      return NextResponse.json({ error: "An earlier submission has an unknown outcome. Check HMRC and reconcile it before submitting again." }, { status: 409 });
    }
    const propertyMapped = businessType === "self-employment" ? undefined
      : mapPropertyQuarterlyRecords(recordBusinessId, businessType, Number(taxYear.slice(0, 4)), fromDate, toDate, totals.rows, extras);
    const mapped = propertyMapped ?? mapSelfEmploymentQuarterlyRecords(recordBusinessId, fromDate, toDate, totals.rows,
      { startYear: Number(taxYear.slice(0, 4)), adjustments });
    if (!mapped.ok || mapped.fingerprint !== fingerprint) {
      await client.query("ROLLBACK");
      inTransaction = false;
      return NextResponse.json({ error: mapped.ok ? "Records changed since review; review them again." : mapped.error }, { status: 409 });
    }
    if (verifiedProperties && propertyMapped?.ok) {
      const entries = mapped.payload.foreignProperty as { propertyId: string }[];
      if (entries.some(({ propertyId }) => !verifiedProperties!.has(propertyId)
        || (propertyMapped.propertyCountries[propertyId] ?? []).some((country) => country !== verifiedProperties!.get(propertyId)))) {
        await client.query("ROLLBACK");
        inTransaction = false;
        return NextResponse.json({ error: "A property ID or country does not match HMRC property details. Correct the records and review again." }, { status: 409 });
      }
    }
    const inserted = await client.query(
      `INSERT INTO public.record_submission_snapshots
         (id, user_id, record_business_id, tax_year, period_start, period_end, payload, hmrc_response)
       VALUES ($1, $2, $3, $4, $5, $6, $7::jsonb, $8::jsonb)
       ON CONFLICT (id) DO NOTHING RETURNING id`,
      [submissionId, auth.userId, recordBusinessId, taxYear, fromDate, toDate, JSON.stringify(mapped.payload),
        JSON.stringify({ requestKey, ...(businessType !== "self-employment" && { propertySupplementaryValues: extras }),
          ...(businessType === "self-employment" && { quarterlyAdjustments: adjustments }) })],
    );
    if (!inserted.rows[0]) {
      await client.query("ROLLBACK");
      inTransaction = false;
      return NextResponse.json({ error: "Submission ID is already in use" }, { status: 409 });
    }
    await client.query(
      `INSERT INTO public.record_submission_items
         (submission_id, user_id, digital_record_id, record_version, record_snapshot)
       SELECT $1, r.user_id, r.id, r.version, to_jsonb(r)
       FROM public.digital_records r
       WHERE r.user_id = $2 AND r.record_business_id = $3 AND r.archived_at IS NULL
         AND r.record_date >= $4 AND r.record_date <= $5`,
      [submissionId, auth.userId, recordBusinessId, fromDate, toDate],
    );
    await client.query("COMMIT");
    inTransaction = false;
    snapshotCreated = true;

    let response: Response;
    try {
      // Do not initiate the HMRC call if the guard transaction was lost.
      await guard.query("SELECT 1");
      const historicalPeriod = businessType === "self-employment" && Number(taxYear.slice(0, 4)) < 2025;
      response = await fetch(
        `${HMRC_CONFIG.testApiUrl}/individuals/business/${businessType === "self-employment" ? "self-employment" : `property/${businessType === "uk-property" ? "uk" : "foreign"}`}/${nino}/${businessId}/${historicalPeriod ? "period" : `cumulative/${taxYear}`}`,
        {
          method: historicalPeriod ? "POST" : "PUT",
          headers: {
            Accept: businessType === "self-employment" ? "application/vnd.hmrc.5.0+json" : "application/vnd.hmrc.6.0+json", Authorization: `Bearer ${token}`,
            "Content-Type": "application/json", ...fraudHeaders, "Gov-Test-Scenario": "STATEFUL",
          },
          body: JSON.stringify(mapped.payload),
          signal: AbortSignal.any([abortOnGuardError.signal, AbortSignal.timeout(60000)]),
        },
      );
    } catch (error) {
      await logRecordRouteError("quarterly submission transport", error);
      await client.query(
        `UPDATE public.record_submission_snapshots SET outcome = 'unknown', updated_at = now()
         WHERE id = $1 AND user_id = $2`,
        [submissionId, auth.userId],
      );
      return NextResponse.json({ error: "The outcome is unknown. Check HMRC before retrying.", submissionId }, { status: 502 });
    }
    const body = readHmrcBody(await response.text());
    const correlationId = safeHmrcCorrelationId(response.headers.get("X-CorrelationId"), [nino, businessId, token]);
    const historicalPeriod = businessType === "self-employment" && Number(taxYear.slice(0, 4)) < 2025;
    const validPeriodId = isRecord(body) && typeof body.periodId === "string" && body.periodId.length > 0
      && body.periodId.length <= 200 && !/[\u0000-\u001f\u007f]/.test(body.periodId)
      && ![nino, businessId, token].some((secret) => (body.periodId as string).includes(secret));
    if ((historicalPeriod && response.status === 200 && validPeriodId)
      || (!historicalPeriod && response.status === 204 && body === undefined)) {
      await client.query(
        `UPDATE public.record_submission_snapshots
         SET outcome = 'succeeded', hmrc_status = $3, hmrc_correlation_id = $4,
             hmrc_response = hmrc_response || $5::jsonb, updated_at = now()
         WHERE id = $1 AND user_id = $2`,
        [submissionId, auth.userId, response.status, correlationId ?? null,
          JSON.stringify(historicalPeriod && validPeriodId ? { periodId: (body as { periodId: string }).periodId } : {})],
      );
      return NextResponse.json({ success: true, submissionId });
    }
    if (response.status < 400) {
      await client.query(
        `UPDATE public.record_submission_snapshots
         SET outcome = 'unknown', hmrc_status = $3, hmrc_correlation_id = $4, updated_at = now()
         WHERE id = $1 AND user_id = $2`,
        [submissionId, auth.userId, response.status, correlationId ?? null],
      );
      return NextResponse.json({ error: "HMRC returned an unexpected response. Check whether it received the update before retrying.", submissionId }, { status: 502 });
    }
    const forwarded = await hmrcErrorResponse(
      response.status, body, "record quarterly submission", [nino, businessId, token],
      response.headers.get("X-CorrelationId"), markCurrentHmrcAuthorizationRequired,
    );
    const safeBody = await forwarded.json();
    const outcome = response.status >= 400 && response.status < 500 && response.status !== 408 ? "failed" : "unknown";
    await client.query(
      `UPDATE public.record_submission_snapshots
       SET outcome = $3, hmrc_status = $4, hmrc_correlation_id = $5,
           hmrc_response = hmrc_response || $6::jsonb, updated_at = now()
       WHERE id = $1 AND user_id = $2`,
      [submissionId, auth.userId, outcome, response.status, correlationId ?? null, JSON.stringify(safeBody)],
    );
    return NextResponse.json({ ...safeBody, submissionId, ...(outcome === "unknown" && { outcome: "unknown" }) }, { status: response.status });
  } catch (error) {
    if (inTransaction) {
      try { await client.query("ROLLBACK"); } catch { dataBroken = true; }
    }
    await logRecordRouteError("quarterly submission", error);
    return NextResponse.json({
      error: snapshotCreated
        ? "The submission outcome could not be recorded. Check HMRC before retrying."
        : "Unable to prepare the submission",
      ...(snapshotCreated && { submissionId }),
    }, { status: 500 });
  } finally {
    guard?.removeListener("error", onGuardError);
    if (guardTransaction) {
      try {
        await guard.query("ROLLBACK");
      } catch {
        guard.release(true);
        guard = undefined;
      }
    }
    guard?.release(abortOnGuardError.signal.aborted);
    client.release(dataBroken);
    releaseSlot();
  }
}
