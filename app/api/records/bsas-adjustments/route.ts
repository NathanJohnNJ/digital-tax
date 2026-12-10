import { createHash } from "node:crypto";
import { NextRequest, NextResponse } from "next/server";
import { HMRC_CONFIG } from "@/config/hmrc";
import { pool } from "@/lib/db";
import { isUuid } from "@/lib/digitalRecords";
import { getRecordUser, logRecordRouteError } from "@/lib/digitalRecordsServer";
import { buildBsasAdjustments } from "@/lib/bsasAdjustments";
import { tryAcquireSubmissionSlot } from "@/lib/recordSubmissionGuard";
import { matchesRetrievedQuarterlyPayload } from "@/lib/compareQuarterlyPayload";
import { getCurrentHmrcAccessToken, markCurrentHmrcAuthorizationRequired } from "@/lib/hmrcTokens";
import { buildFraudPreventionHeaders } from "@/app/api/utils/buildFraudPreventionHeaders";
import { isFraudClientData } from "@/app/api/utils/hmrcFraudValidation";
import { bsasSummaryFingerprint, isBsasList, isBsasSummary, listConfirmsUnadjusted } from "@/app/api/utils/bsasValidation";
import { hasEmptyForeignAdjustments, isBsasAdjustmentCandidate } from "@/lib/bsasSummaryState";
import { isDetailsResponse } from "@/app/api/utils/foreignPropertyDetailsValidation";
import { hmrcErrorResponse, isBusinessDetailsResponse, isRecord, isValidBusinessId, isValidCalculationId, isValidNino, isValidTaxYear, readHmrcBody, readJsonRecord, safeHmrcCorrelationId } from "@/app/api/utils/hmrcValidation";

export async function GET(request: NextRequest) {
  const auth = await getRecordUser();
  if (!auth.ok) return auth.response;
  const businessId = request.nextUrl.searchParams.get("businessId");
  const taxYear = request.nextUrl.searchParams.get("taxYear");
  if (!isValidBusinessId(businessId) || !isValidTaxYear(taxYear)) return NextResponse.json({ error: "Business or tax year is invalid" }, { status: 400 });
  try {
    const result = await pool.query(
      `SELECT a.id::text AS "submissionId", a.calculation_id AS "calculationId",
              a.accounting_basis AS "accountingBasis", a.quarterly_submission_id::text AS "quarterlySubmissionId",
              a.source_calculation AS "sourceCalculation", a.payload, a.adjustment_lines AS "adjustmentLines",
              a.outcome, a.hmrc_status AS "hmrcStatus", a.created_at AS "createdAt",
              a.hmrc_response->'reconciliation' AS reconciliation
       FROM public.bsas_adjustment_submissions a
       JOIN public.record_businesses b ON b.id = a.record_business_id AND b.user_id = a.user_id
       WHERE a.user_id = $1 AND b.hmrc_business_id = $2 AND a.tax_year = $3
       ORDER BY a.created_at DESC, a.id DESC LIMIT 100`,
      [auth.userId, businessId, taxYear],
    );
    return NextResponse.json({ submissions: result.rows }, { headers: { "Cache-Control": "private, no-store" } });
  } catch (error) {
    await logRecordRouteError("BSAS adjustment history", error);
    return NextResponse.json({ error: "Unable to load adjustment history" }, { status: 500 });
  }
}

export async function POST(request: NextRequest) {
  const auth = await getRecordUser();
  if (!auth.ok) return auth.response;
  const parsed = await readJsonRecord(request);
  if (!parsed.ok) return NextResponse.json({ error: parsed.error }, { status: 400 });
  const { submissionId, quarterlySubmissionId, summaryFingerprint, nino, businessId, businessType,
    taxYear, calculationId, accountingBasis, zeroAdjustments, lines, confirm, clientData } = parsed.value;
  if (!isUuid(submissionId) || !isUuid(quarterlySubmissionId) || typeof summaryFingerprint !== "string"
    || !/^[a-f0-9]{64}$/.test(summaryFingerprint) || !isValidNino(nino) || !isValidBusinessId(businessId)
    || (businessType !== "self-employment" && businessType !== "uk-property" && businessType !== "foreign-property")
    || !isValidTaxYear(taxYear) || Number(taxYear.slice(0, 4)) < 2025 || !isValidCalculationId(calculationId)
    || confirm !== true || !isFraudClientData(clientData)
    || Object.keys(parsed.value).some((key) => !["submissionId", "quarterlySubmissionId", "summaryFingerprint", "nino", "businessId",
      "businessType", "taxYear", "calculationId", "accountingBasis", "zeroAdjustments", "lines", "confirm", "clientData"].includes(key))) {
    return NextResponse.json({ error: "Adjustment submission details are invalid" }, { status: 400 });
  }
  const built = buildBsasAdjustments(businessType, Number(taxYear.slice(0, 4)), accountingBasis, zeroAdjustments, lines);
  if (!built.ok) return NextResponse.json({ error: built.error }, { status: 400 });
  const requestKey = createHash("sha256").update(JSON.stringify([
    nino, businessId, businessType, taxYear, calculationId, quarterlySubmissionId, summaryFingerprint, built.basis, built.payload, built.lines,
  ])).digest("hex");
  try {
    const previous = await pool.query(`SELECT outcome, request_key AS "requestKey" FROM public.bsas_adjustment_submissions WHERE id = $1 AND user_id = $2`, [submissionId, auth.userId]);
    if (previous.rows[0]) return previous.rows[0].outcome === "succeeded" && previous.rows[0].requestKey === requestKey
      ? NextResponse.json({ success: true, submissionId, previouslySubmitted: true })
      : NextResponse.json({ error: "This adjustment reference has already been used. Check its history.", submissionId }, { status: 409 });
    const business = await pool.query(
      `SELECT id::text AS id FROM public.record_businesses
       WHERE user_id = $1 AND hmrc_business_id = $2 AND type_of_business = $3 AND is_active = true`,
      [auth.userId, businessId, businessType],
    );
    if (!business.rows[0]) return NextResponse.json({ error: "Active business not found for this account" }, { status: 404 });
  } catch (error) {
    await logRecordRouteError("BSAS adjustment preparation", error);
    return NextResponse.json({ error: "Unable to prepare adjustments" }, { status: 500 });
  }
  let token: string;
  let fraudHeaders: Record<string, string>;
  try {
    fraudHeaders = await buildFraudPreventionHeaders(clientData, request);
    const tokenResult = await getCurrentHmrcAccessToken();
    if (!tokenResult.ok) return NextResponse.json({ error: tokenResult.error }, { status: tokenResult.status });
    token = tokenResult.accessToken;
  } catch (error) {
    await logRecordRouteError("BSAS adjustment authorization", error);
    return NextResponse.json({ error: "Unable to prepare adjustments" }, { status: 500 });
  }
  const slot = tryAcquireSubmissionSlot();
  if (!slot) return NextResponse.json({ error: "Submission service is busy. Please try again." }, { status: 503 });
  let client;
  let guard;
  try {
    client = await pool.connect();
    guard = await pool.connect();
  } catch (error) {
    client?.release(); slot();
    await logRecordRouteError("BSAS adjustment connection", error);
    return NextResponse.json({ error: "Unable to prepare adjustments" }, { status: 500 });
  }
  let guardTransaction = false;
  let dataTransaction = false;
  let dataBroken = false;
  let snapshotCreated = false;
  const abortOnGuardError = new AbortController();
  const onGuardError = () => abortOnGuardError.abort();
  guard.on("error", onGuardError);
  try {
    await guard.query("BEGIN"); guardTransaction = true;
    const lock = await guard.query("SELECT pg_try_advisory_xact_lock(hashtext($1), hashtext($2)) AS acquired", [auth.userId, `${businessId}:${taxYear}`]);
    if (!lock.rows[0]?.acquired) return NextResponse.json({ error: "Another submission for this business and year is in progress" }, { status: 409 });

    const summaryResponse = await fetch(
      `${HMRC_CONFIG.testApiUrl}/individuals/self-assessment/adjustable-summary/${nino}/${businessType}/${calculationId}/${taxYear}`,
      { headers: { Accept: "application/vnd.hmrc.7.0+json", Authorization: `Bearer ${token}`, ...fraudHeaders, "Gov-Test-Scenario": "STATEFUL" }, signal: AbortSignal.any([abortOnGuardError.signal, AbortSignal.timeout(60000)]) },
    );
    const summary = readHmrcBody(await summaryResponse.text());
    if (!summaryResponse.ok) return hmrcErrorResponse(summaryResponse.status, summary, "BSAS adjustment review", [nino, businessId, token],
      summaryResponse.headers.get("X-CorrelationId"), markCurrentHmrcAuthorizationRequired);
    if (summaryResponse.status !== 200 || !isBsasSummary(summary, calculationId, businessId, taxYear, nino)) {
      return NextResponse.json({ error: "HMRC returned an unexpected business summary." }, { status: 502 });
    }
    if (!isBsasAdjustmentCandidate(summary, businessType) || bsasSummaryFingerprint(summary) !== summaryFingerprint) {
      return NextResponse.json({ error: "The business summary has changed or is no longer adjustable. Retrieve it again." }, { status: 409 });
    }
    if (hasEmptyForeignAdjustments(summary, businessType)) {
      // An empty object is not proof of no adjustments. Require a matching
      // stateful list entry; the local duplicate check still runs below.
      const params = new URLSearchParams({ businessId, typeOfBusiness: businessType });
      const listResponse = await fetch(
        `${HMRC_CONFIG.testApiUrl}/individuals/self-assessment/adjustable-summary/${nino}/${taxYear}?${params}`,
        { headers: { Accept: "application/vnd.hmrc.7.0+json", Authorization: `Bearer ${token}`, ...fraudHeaders, "Gov-Test-Scenario": "STATEFUL" },
          signal: AbortSignal.any([abortOnGuardError.signal, AbortSignal.timeout(60000)]) },
      );
      const list = readHmrcBody(await listResponse.text());
      if (!listResponse.ok) return hmrcErrorResponse(listResponse.status, list, "BSAS adjustment list verification",
        [nino, businessId, token], listResponse.headers.get("X-CorrelationId"), markCurrentHmrcAuthorizationRequired);
      if (listResponse.status !== 200 || !isBsasList(list, businessId, businessType, taxYear)) {
        console.error("HMRC BSAS adjustment list verification returned an unexpected response", {
          status: listResponse.status,
          correlationId: safeHmrcCorrelationId(listResponse.headers.get("X-CorrelationId"), [nino, businessId, token]),
        });
        return NextResponse.json({ error: "HMRC returned an unexpected business summary list." }, { status: 502 });
      }
      if (!listConfirmsUnadjusted(list, calculationId, summary.metadata.requestedDateTime)) {
        return NextResponse.json({ error: "HMRC's summary list does not confirm this calculation is unadjusted. Review HMRC history before submitting." }, { status: 409 });
      }
    }
    const basisResponse = await fetch(
      `${HMRC_CONFIG.testApiUrl}/individuals/business/details/${nino}/${businessId}/${taxYear}/accounting-type`,
      { headers: { Accept: "application/vnd.hmrc.2.0+json", Authorization: `Bearer ${token}`, ...fraudHeaders, "Gov-Test-Scenario": "STATEFUL" },
        signal: AbortSignal.any([abortOnGuardError.signal, AbortSignal.timeout(60000)]) },
    );
    const basis = readHmrcBody(await basisResponse.text());
    if (!basisResponse.ok) return hmrcErrorResponse(basisResponse.status, basis, "BSAS accounting type verification",
      [nino, businessId, token], basisResponse.headers.get("X-CorrelationId"), markCurrentHmrcAuthorizationRequired);
    if (basisResponse.status !== 200 || !isRecord(basis) || (basis.accountingType !== "CASH" && basis.accountingType !== "ACCRUAL")) {
      return NextResponse.json({ error: "HMRC returned an unexpected accounting type." }, { status: 502 });
    }
    if (basis.accountingType !== (built.basis === "cash" ? "CASH" : "ACCRUAL")) {
      return NextResponse.json({ error: "The selected accounting basis does not match HMRC's recorded accounting type. Review it before submitting adjustments." }, { status: 409 });
    }
    if (businessType === "foreign-property" && Number(taxYear.slice(0, 4)) >= 2026 && built.lines.length) {
      const propertyResponse = await fetch(
        `${HMRC_CONFIG.testApiUrl}/individuals/business/property/foreign/${nino}/${businessId}/details/${taxYear}`,
        { headers: { Accept: "application/vnd.hmrc.6.0+json", Authorization: `Bearer ${token}`, ...fraudHeaders, "Gov-Test-Scenario": "STATEFUL" }, signal: AbortSignal.any([abortOnGuardError.signal, AbortSignal.timeout(60000)]) },
      );
      const properties = readHmrcBody(await propertyResponse.text());
      if (!propertyResponse.ok) return hmrcErrorResponse(propertyResponse.status, properties, "BSAS property verification", [nino, businessId, token],
        propertyResponse.headers.get("X-CorrelationId"), markCurrentHmrcAuthorizationRequired);
      if (propertyResponse.status !== 200 || !isDetailsResponse(properties)) return NextResponse.json({ error: "HMRC returned unexpected property details." }, { status: 502 });
      const ids = new Set(properties.foreignPropertyDetails.map((property) => property.propertyId.toLowerCase()));
      if (built.lines.some((line) => !ids.has(line.group))) return NextResponse.json({ error: "An adjustment property ID does not match HMRC property details." }, { status: 409 });
    }
    const quarterlyResponse = await fetch(
      `${HMRC_CONFIG.testApiUrl}/individuals/business/${businessType === "self-employment" ? "self-employment" : `property/${businessType === "uk-property" ? "uk" : "foreign"}`}/${nino}/${businessId}/cumulative/${taxYear}`,
      { headers: { Accept: businessType === "self-employment" ? "application/vnd.hmrc.5.0+json" : "application/vnd.hmrc.6.0+json",
        Authorization: `Bearer ${token}`, ...fraudHeaders, "Gov-Test-Scenario": "STATEFUL" },
      signal: AbortSignal.any([abortOnGuardError.signal, AbortSignal.timeout(60000)]) },
    );
    const quarterlyBody = readHmrcBody(await quarterlyResponse.text());
    if (!quarterlyResponse.ok) return hmrcErrorResponse(quarterlyResponse.status, quarterlyBody, "BSAS quarterly verification",
      [nino, businessId, token], quarterlyResponse.headers.get("X-CorrelationId"), markCurrentHmrcAuthorizationRequired);
    if (quarterlyResponse.status !== 200 || !isRecord(quarterlyBody)) return NextResponse.json({ error: "HMRC returned an unexpected quarterly summary." }, { status: 502 });

    await client.query("BEGIN ISOLATION LEVEL REPEATABLE READ"); dataTransaction = true;
    const snapshot = await client.query(
      `SELECT s.id::text AS id, s.record_business_id::text AS "recordBusinessId",
              s.period_start::text AS "fromDate", s.period_end::text AS "toDate", s.payload
       FROM public.record_submission_snapshots s
       JOIN public.record_businesses b ON b.id = s.record_business_id AND b.user_id = s.user_id
       WHERE s.user_id = $1 AND b.hmrc_business_id = $2 AND b.type_of_business = $3 AND b.is_active = true
         AND s.tax_year = $4
         AND (s.outcome = 'succeeded' OR (s.outcome IN ('pending', 'unknown')
           AND s.hmrc_response->'reconciliation'->>'decision' = 'received'))
       ORDER BY s.created_at DESC, s.id DESC LIMIT 1`,
      [auth.userId, businessId, businessType, taxYear],
    );
    const source = snapshot.rows[0];
    if (!source || source.id !== quarterlySubmissionId) {
      return NextResponse.json({ error: "Review the latest successful or checked-received quarterly submission before adjusting." }, { status: 409 });
    }
    const endYear = Number(taxYear.slice(0, 4)) + 1;
    // A latest period choice is not election history: an election may have
    // been withdrawn after this tax year. March 31 is a candidate calendar
    // final date, not proof of an election or a fulfilled obligation.
    if (source.toDate !== `${endYear}-04-05` && source.toDate !== `${endYear}-03-31`) {
      const detailsResponse = await fetch(
        `${HMRC_CONFIG.testApiUrl}/individuals/business/details/${nino}/${businessId}`,
        { headers: { Accept: "application/vnd.hmrc.2.0+json", Authorization: `Bearer ${token}`, ...fraudHeaders, "Gov-Test-Scenario": "STATEFUL" },
          signal: AbortSignal.any([abortOnGuardError.signal, AbortSignal.timeout(60000)]) },
      );
      const details = readHmrcBody(await detailsResponse.text());
      if (!detailsResponse.ok) return hmrcErrorResponse(detailsResponse.status, details, "BSAS reporting period verification",
        [nino, businessId, token], detailsResponse.headers.get("X-CorrelationId"), markCurrentHmrcAuthorizationRequired);
      if (detailsResponse.status !== 200 || !isBusinessDetailsResponse(details)
        || details.businessId.toUpperCase() !== businessId.toUpperCase() || details.typeOfBusiness !== businessType) {
        return NextResponse.json({ error: "HMRC returned unexpected business details." }, { status: 502 });
      }
      const ceased = details.cessationDate === source.toDate;
      if (!ceased) {
        return NextResponse.json({ error: "The latest quarterly snapshot does not end on a standard or calendar final date or HMRC's cessation date." }, { status: 409 });
      }
    }
    if (!isRecord(summary.inputs.submissionPeriod) || summary.inputs.submissionPeriod.startDate !== source.fromDate
      || summary.inputs.submissionPeriod.endDate !== source.toDate
      || !matchesRetrievedQuarterlyPayload(businessType, source.payload, quarterlyBody)) {
      return NextResponse.json({ error: "HMRC's quarterly summary does not match the reviewed record snapshot. Review and reconcile it before adjusting." }, { status: 409 });
    }
    const unresolved = await client.query(
      `SELECT id FROM public.record_submission_snapshots WHERE user_id = $1 AND record_business_id = $2 AND tax_year = $3
       AND outcome IN ('pending', 'unknown') AND hmrc_response->'reconciliation' IS NULL
       UNION ALL
       SELECT id FROM public.bsas_adjustment_submissions WHERE user_id = $1 AND record_business_id = $2 AND tax_year = $3
       AND outcome IN ('pending', 'unknown') AND hmrc_response->'reconciliation' IS NULL
       UNION ALL
       SELECT id FROM public.record_accounting_type_submissions WHERE user_id = $1 AND record_business_id = $2 AND tax_year = $3
       AND outcome IN ('pending', 'unknown') AND hmrc_response->'reconciliation' IS NULL
       UNION ALL
       SELECT id FROM public.record_quarterly_type_submissions WHERE user_id = $1 AND record_business_id = $2 AND tax_year = $3
       AND outcome IN ('pending', 'unknown') AND hmrc_response->'reconciliation' IS NULL
       UNION ALL SELECT id FROM public.record_annual_submissions WHERE user_id = $1 AND record_business_id = $2 AND tax_year = $3
       AND outcome IN ('pending', 'unknown') AND hmrc_response->'reconciliation' IS NULL LIMIT 1`,
      [auth.userId, source.recordBusinessId, taxYear],
    );
    if (unresolved.rows[0]) return NextResponse.json({ error: "Check and reconcile the earlier uncertain submission first." }, { status: 409 });
    const duplicate = await client.query(
      `SELECT id FROM public.bsas_adjustment_submissions WHERE user_id = $1 AND record_business_id = $2
       AND tax_year = $3 AND calculation_id = $4
       AND (outcome = 'succeeded' OR hmrc_response->'reconciliation'->>'decision' = 'received') LIMIT 1`,
      [auth.userId, source.recordBusinessId, taxYear, calculationId],
    );
    if (duplicate.rows[0]) return NextResponse.json({ error: "This summary has already been adjusted. Generate and review a new summary." }, { status: 409 });
    const changed = await client.query(
      `SELECT EXISTS (
        (SELECT r.id, r.version FROM public.digital_records r
         WHERE r.user_id = $1 AND r.record_business_id = $2 AND r.archived_at IS NULL
           AND r.record_date >= $3 AND r.record_date <= $4
         EXCEPT SELECT i.digital_record_id, i.record_version FROM public.record_submission_items i WHERE i.user_id = $1 AND i.submission_id = $5)
        UNION ALL
        (SELECT i.digital_record_id, i.record_version FROM public.record_submission_items i WHERE i.user_id = $1 AND i.submission_id = $5
         EXCEPT SELECT r.id, r.version FROM public.digital_records r
         WHERE r.user_id = $1 AND r.record_business_id = $2 AND r.archived_at IS NULL
           AND r.record_date >= $3 AND r.record_date <= $4)
       ) AS changed`, [auth.userId, source.recordBusinessId, source.fromDate, source.toDate, quarterlySubmissionId],
    );
    if (changed.rows[0]?.changed !== false) return NextResponse.json({ error: "Digital records changed after the reviewed quarterly update. Resubmit and generate a new summary." }, { status: 409 });
    const inserted = await client.query(
      `INSERT INTO public.bsas_adjustment_submissions
       (id, user_id, record_business_id, tax_year, calculation_id, accounting_basis, quarterly_submission_id,
        source_calculation, payload, adjustment_lines, request_key)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8::jsonb,$9::jsonb,$10::jsonb,$11)
       ON CONFLICT (id) DO NOTHING RETURNING id`,
      [submissionId, auth.userId, source.recordBusinessId, taxYear, calculationId, built.basis, quarterlySubmissionId,
        JSON.stringify(summary.adjustableSummaryCalculation), JSON.stringify(built.payload), JSON.stringify(built.lines), requestKey],
    );
    if (!inserted.rows[0]) return NextResponse.json({ error: "Adjustment reference already in use" }, { status: 409 });
    await client.query("COMMIT"); dataTransaction = false; snapshotCreated = true;
    await guard.query("SELECT 1");
    const response = await fetch(
      `${HMRC_CONFIG.testApiUrl}/individuals/self-assessment/adjustable-summary/${nino}/${businessType}/${calculationId}/adjust/${taxYear}`,
      { method: "POST", headers: { Accept: "application/vnd.hmrc.7.0+json", Authorization: `Bearer ${token}`, "Content-Type": "application/json", ...fraudHeaders, "Gov-Test-Scenario": "STATEFUL" },
        body: JSON.stringify(built.payload), signal: AbortSignal.any([abortOnGuardError.signal, AbortSignal.timeout(60000)]) },
    );
    const responseBody = readHmrcBody(await response.text());
    const correlationId = safeHmrcCorrelationId(response.headers.get("X-CorrelationId"), [nino, businessId, token]);
    if (response.status === 200 && responseBody === undefined) {
      await client.query(`UPDATE public.bsas_adjustment_submissions SET outcome = 'succeeded', hmrc_status = $3, hmrc_correlation_id = $4, updated_at = now() WHERE id = $1 AND user_id = $2`,
        [submissionId, auth.userId, response.status, correlationId ?? null]);
      return NextResponse.json({ success: true, submissionId });
    }
    if (response.status < 400) {
      await client.query(`UPDATE public.bsas_adjustment_submissions SET outcome = 'unknown', hmrc_status = $3, hmrc_correlation_id = $4, updated_at = now() WHERE id = $1 AND user_id = $2`,
        [submissionId, auth.userId, response.status, correlationId ?? null]);
      return NextResponse.json({ error: "Unexpected HMRC response. Check whether adjustments were received before retrying.", submissionId }, { status: 502 });
    }
    const forwarded = await hmrcErrorResponse(response.status, responseBody, "BSAS adjustments", [nino, businessId, token],
      response.headers.get("X-CorrelationId"), markCurrentHmrcAuthorizationRequired);
    const safeBody = await forwarded.json();
    const outcome = response.status >= 400 && response.status < 500 && response.status !== 408 ? "failed" : "unknown";
    await client.query(`UPDATE public.bsas_adjustment_submissions SET outcome = $3, hmrc_status = $4, hmrc_correlation_id = $5,
      hmrc_response = hmrc_response || $6::jsonb, updated_at = now() WHERE id = $1 AND user_id = $2`,
    [submissionId, auth.userId, outcome, response.status, correlationId ?? null, JSON.stringify(safeBody)]);
    return NextResponse.json({ ...safeBody, submissionId, ...(outcome === "unknown" && { outcome }) }, { status: response.status });
  } catch (error) {
    await logRecordRouteError("BSAS adjustment submission", error);
    if (snapshotCreated) {
      try { await client.query(`UPDATE public.bsas_adjustment_submissions SET outcome = 'unknown', updated_at = now() WHERE id = $1 AND user_id = $2 AND outcome = 'pending'`, [submissionId, auth.userId]); }
      catch { dataBroken = true; }
    }
    return NextResponse.json({ error: snapshotCreated
      ? "The adjustment outcome is unknown. Check HMRC before retrying."
      : "Unable to prepare the adjustment; no adjustment was sent.", ...(snapshotCreated && { submissionId }) }, { status: snapshotCreated ? 502 : 500 });
  } finally {
    if (dataTransaction) {
      try { await client.query("ROLLBACK"); } catch { dataBroken = true; }
    }
    guard.removeListener("error", onGuardError);
    if (guardTransaction) {
      try { await guard.query("ROLLBACK"); } catch { guard.release(true); guard = undefined; }
    }
    guard?.release(abortOnGuardError.signal.aborted); client.release(dataBroken); slot();
  }
}

export async function PATCH(request: NextRequest) {
  const auth = await getRecordUser();
  if (!auth.ok) return auth.response;
  const parsed = await readJsonRecord(request);
  if (!parsed.ok) return NextResponse.json({ error: parsed.error }, { status: 400 });
  const { submissionId, decision, note, confirm } = parsed.value;
  if (!isUuid(submissionId) || (decision !== "received" && decision !== "not-received")
    || typeof note !== "string" || !note.trim() || note.length > 500 || confirm !== true
    || Object.keys(parsed.value).some((key) => !["submissionId", "decision", "note", "confirm"].includes(key))) {
    return NextResponse.json({ error: "A checked outcome and explanation are required" }, { status: 400 });
  }
  let client;
  try {
    client = await pool.connect();
    const lookup = await client.query(
      `SELECT b.hmrc_business_id AS "businessId", a.tax_year AS "taxYear"
       FROM public.bsas_adjustment_submissions a JOIN public.record_businesses b ON b.id = a.record_business_id AND b.user_id = a.user_id
       WHERE a.id = $1 AND a.user_id = $2`, [submissionId, auth.userId],
    );
    if (!lookup.rows[0]) return NextResponse.json({ error: "Adjustment not found" }, { status: 404 });
    await client.query("BEGIN");
    let finished = false;
    try {
      const lock = await client.query("SELECT pg_try_advisory_xact_lock(hashtext($1), hashtext($2)) AS acquired",
        [auth.userId, `${lookup.rows[0].businessId}:${lookup.rows[0].taxYear}`]);
      if (!lock.rows[0]?.acquired) return NextResponse.json({ error: "A submission is still in progress" }, { status: 409 });
      const result = await client.query(
        `UPDATE public.bsas_adjustment_submissions SET hmrc_response = hmrc_response ||
           jsonb_build_object('reconciliation', jsonb_build_object('decision', $3::text, 'note', $4::text, 'checkedAt', now())), updated_at = now()
         WHERE id = $1 AND user_id = $2 AND outcome IN ('pending', 'unknown')
           AND hmrc_response->'reconciliation' IS NULL RETURNING id`, [submissionId, auth.userId, decision, note.trim()],
      );
      if (!result.rows[0]) return NextResponse.json({ error: "This adjustment cannot be reconciled" }, { status: 409 });
      await client.query("COMMIT"); finished = true;
      return NextResponse.json({ success: true });
    } finally {
      if (!finished) try { await client.query("ROLLBACK"); } catch { client.release(true); client = undefined; }
    }
  } catch (error) {
    await logRecordRouteError("BSAS adjustment reconciliation", error);
    return NextResponse.json({ error: "Unable to record the check" }, { status: 500 });
  } finally { client?.release(); }
}
