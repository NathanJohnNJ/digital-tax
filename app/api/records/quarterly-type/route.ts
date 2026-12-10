import { createHash } from "node:crypto";
import { NextRequest, NextResponse } from "next/server";
import { HMRC_CONFIG } from "@/config/hmrc";
import { pool } from "@/lib/db";
import { isUuid } from "@/lib/digitalRecords";
import { getRecordUser, logRecordRouteError } from "@/lib/digitalRecordsServer";
import { tryAcquireSubmissionSlot } from "@/lib/recordSubmissionGuard";
import { getCurrentHmrcAccessToken, markCurrentHmrcAuthorizationRequired } from "@/lib/hmrcTokens";
import { buildFraudPreventionHeaders } from "@/app/api/utils/buildFraudPreventionHeaders";
import { isFraudClientData } from "@/app/api/utils/hmrcFraudValidation";
import { getFromDate } from "@/app/api/utils/ukTaxYear";
import { hmrcErrorResponse, isBusinessDetailsResponse, isValidBusinessId, isValidNino, isValidTaxYear, readHmrcBody, readJsonRecord, safeHmrcCorrelationId } from "@/app/api/utils/hmrcValidation";

export async function GET(request: NextRequest) {
  const auth = await getRecordUser();
  if (!auth.ok) return auth.response;
  const businessId = request.nextUrl.searchParams.get("businessId");
  const taxYear = request.nextUrl.searchParams.get("taxYear");
  if (!isValidBusinessId(businessId) || !isValidTaxYear(taxYear)) return NextResponse.json({ error: "Invalid business or tax year" }, { status: 400 });
  try {
    const history = await pool.query(
      `SELECT s.id::text AS "submissionId", s.quarterly_type AS "quarterlyType", s.note, s.outcome,
              s.hmrc_status AS "hmrcStatus", s.created_at AS "createdAt", s.hmrc_response->'reconciliation' AS reconciliation
       FROM public.record_quarterly_type_submissions s JOIN public.record_businesses b ON b.id = s.record_business_id AND b.user_id = s.user_id
       WHERE s.user_id = $1 AND b.hmrc_business_id = $2 AND s.tax_year = $3 ORDER BY s.created_at DESC, s.id DESC LIMIT 100`,
      [auth.userId, businessId, taxYear],
    );
    return NextResponse.json({ submissions: history.rows }, { headers: { "Cache-Control": "private, no-store" } });
  } catch (error) {
    await logRecordRouteError("Quarterly period type history", error);
    return NextResponse.json({ error: "Unable to load period type history" }, { status: 500 });
  }
}

export async function POST(request: NextRequest) {
  const auth = await getRecordUser();
  if (!auth.ok) return auth.response;
  const parsed = await readJsonRecord(request);
  if (!parsed.ok) return NextResponse.json({ error: parsed.error }, { status: 400 });
  const { action, nino, businessId, taxYear, clientData, submissionId, quarterlyType, note, confirm, decision } = parsed.value;
  const keys = action === "retrieve"
    ? ["action", "nino", "businessId", "taxYear", "clientData"]
    : action === "update"
      ? ["action", "nino", "businessId", "taxYear", "clientData", "submissionId", "quarterlyType", "note", "confirm"]
      : ["action", "nino", "businessId", "taxYear", "clientData", "submissionId", "decision", "note", "confirm"];
  if (!["retrieve", "update", "reconcile"].includes(String(action)) || Object.keys(parsed.value).some((key) => !keys.includes(key))
    || !isValidNino(nino) || !isValidBusinessId(businessId) || !isValidTaxYear(taxYear) || !isFraudClientData(clientData)
    || (action !== "retrieve" && (!isUuid(submissionId) || confirm !== true || typeof note !== "string" || note.trim().length < 1 || note.trim().length > 500))
    || (action === "update" && quarterlyType !== "standard" && quarterlyType !== "calendar")
    || (action === "reconcile" && decision !== "received" && decision !== "not-received")) {
    return NextResponse.json({ error: "Invalid quarterly period type request" }, { status: 400 });
  }
  const currentStart = Number(getFromDate().slice(0, 4));
  if (action === "update" && taxYear !== `${currentStart}-${String(currentStart + 1).slice(-2)}`) {
    return NextResponse.json({ error: "HMRC only allows updating the current tax year's quarterly period type." }, { status: 400 });
  }
  try {
    const business = await pool.query(
      `SELECT id::text AS id, type_of_business AS "businessType" FROM public.record_businesses WHERE user_id = $1 AND hmrc_business_id = $2 AND is_active = true`,
      [auth.userId, businessId],
    );
    if (business.rows.length !== 1) return NextResponse.json({ error: "Active business not found for this account" }, { status: 404 });
    const recordBusinessId = business.rows[0].id;
    const fraudHeaders = await buildFraudPreventionHeaders(clientData, request);
    const tokenResult = await getCurrentHmrcAccessToken();
    if (!tokenResult.ok) return NextResponse.json({ error: tokenResult.error }, { status: tokenResult.status });
    const token = tokenResult.accessToken;
    const base = `${HMRC_CONFIG.testApiUrl}/individuals/business/details/${nino}/${businessId}`;
    const headers = { Accept: "application/vnd.hmrc.2.0+json", Authorization: `Bearer ${token}`, ...fraudHeaders, "Gov-Test-Scenario": "STATEFUL" };
    if (action === "retrieve") {
      const response = await fetch(base, { headers, signal: AbortSignal.timeout(60000) });
      const body = readHmrcBody(await response.text());
      if (!response.ok) return hmrcErrorResponse(response.status, body, "Quarterly period type retrieval", [nino, businessId, token],
        response.headers.get("X-CorrelationId"), markCurrentHmrcAuthorizationRequired);
      if (response.status !== 200 || !isBusinessDetailsResponse(body) || body.businessId.toUpperCase() !== businessId.toUpperCase()
        || body.typeOfBusiness !== business.rows[0].businessType) {
        return NextResponse.json({ error: "HMRC returned unexpected business details." }, { status: 502 });
      }
      return NextResponse.json({ quarterlyTypeChoice: body.quarterlyTypeChoice ?? null }, { headers: { "Cache-Control": "private, no-store" } });
    }

    const slot = tryAcquireSubmissionSlot();
    if (!slot) return NextResponse.json({ error: "Submission service is busy. Please try again." }, { status: 503 });
    let client;
    let guard;
    try { client = await pool.connect(); guard = await pool.connect(); }
    catch (error) { client?.release(); slot(); throw error; }
    let guardTransaction = false;
    let guardBroken = false;
    let snapshotCreated = false;
    const abort = new AbortController();
    const onGuardError = () => abort.abort();
    guard.on("error", onGuardError);
    try {
      await guard.query("BEGIN"); guardTransaction = true;
      const lock = await guard.query("SELECT pg_try_advisory_xact_lock(hashtext($1), hashtext($2)) AS acquired", [auth.userId, `${businessId}:${taxYear}`]);
      if (!lock.rows[0]?.acquired) return NextResponse.json({ error: "Another submission for this business and year is in progress" }, { status: 409 });
      if (action === "reconcile") {
        const result = await client.query(
          `UPDATE public.record_quarterly_type_submissions SET hmrc_response = jsonb_set(hmrc_response, '{reconciliation}', $1::jsonb), updated_at = now()
           WHERE id = $2 AND user_id = $3 AND record_business_id = $4 AND tax_year = $5
           AND outcome IN ('pending', 'unknown') AND hmrc_response->'reconciliation' IS NULL RETURNING id`,
          [JSON.stringify({ decision, note: (note as string).trim(), reviewedAt: new Date().toISOString() }), submissionId, auth.userId, recordBusinessId, taxYear],
        );
        if (!result.rows[0]) return NextResponse.json({ error: "No unresolved period type update found" }, { status: 409 });
        return NextResponse.json({ success: true });
      }
      const requestKey = createHash("sha256").update(JSON.stringify([nino, businessId, taxYear, quarterlyType, (note as string).trim()])).digest("hex");
      const previous = await client.query(`SELECT outcome, request_key AS "requestKey" FROM public.record_quarterly_type_submissions WHERE id = $1 AND user_id = $2`, [submissionId, auth.userId]);
      if (previous.rows[0]) return previous.rows[0].outcome === "succeeded" && previous.rows[0].requestKey === requestKey
        ? NextResponse.json({ success: true, submissionId, previouslySubmitted: true })
        : NextResponse.json({ error: "This update reference has already been used. Check its history." }, { status: 409 });
      const unresolved = await client.query(
        `SELECT id FROM public.record_submission_snapshots WHERE user_id = $1 AND record_business_id = $2 AND tax_year = $3
         AND outcome IN ('pending', 'unknown') AND hmrc_response->'reconciliation' IS NULL
         UNION ALL SELECT id FROM public.bsas_adjustment_submissions WHERE user_id = $1 AND record_business_id = $2 AND tax_year = $3
         AND outcome IN ('pending', 'unknown') AND hmrc_response->'reconciliation' IS NULL
         UNION ALL SELECT id FROM public.record_accounting_type_submissions WHERE user_id = $1 AND record_business_id = $2 AND tax_year = $3
         AND outcome IN ('pending', 'unknown') AND hmrc_response->'reconciliation' IS NULL
         UNION ALL SELECT id FROM public.record_quarterly_type_submissions WHERE user_id = $1 AND record_business_id = $2 AND tax_year = $3
         AND outcome IN ('pending', 'unknown') AND hmrc_response->'reconciliation' IS NULL
         UNION ALL SELECT id FROM public.record_annual_submissions WHERE user_id = $1 AND record_business_id = $2 AND tax_year = $3
         AND outcome IN ('pending', 'unknown') AND hmrc_response->'reconciliation' IS NULL LIMIT 1`,
        [auth.userId, recordBusinessId, taxYear],
      );
      if (unresolved.rows[0]) return NextResponse.json({ error: "Check and reconcile the earlier uncertain submission first." }, { status: 409 });
      const inserted = await client.query(
        `INSERT INTO public.record_quarterly_type_submissions (id, user_id, record_business_id, tax_year, quarterly_type, note, request_key)
         VALUES ($1,$2,$3,$4,$5,$6,$7) ON CONFLICT (id) DO NOTHING RETURNING id`,
        [submissionId, auth.userId, recordBusinessId, taxYear, quarterlyType, (note as string).trim(), requestKey],
      );
      if (!inserted.rows[0]) return NextResponse.json({ error: "Update reference already in use" }, { status: 409 });
      snapshotCreated = true;
      await guard.query("SELECT 1");
      const response = await fetch(`${base}/${taxYear}`, { method: "PUT", headers: { ...headers, "Content-Type": "application/json" },
        body: JSON.stringify({ quarterlyPeriodType: quarterlyType }), signal: AbortSignal.any([abort.signal, AbortSignal.timeout(60000)]) });
      const body = readHmrcBody(await response.text());
      const outcome = response.status === 204 && body === undefined ? "succeeded"
        : response.status >= 400 && response.status < 500 && response.status !== 408 ? "failed" : "unknown";
      const forwarded = !response.ok ? await hmrcErrorResponse(response.status, body, "Quarterly period type update", [nino, businessId, token],
        response.headers.get("X-CorrelationId"), markCurrentHmrcAuthorizationRequired) : undefined;
      const safeBody = forwarded ? await forwarded.json() : {};
      await client.query(
        `UPDATE public.record_quarterly_type_submissions SET outcome = $1, hmrc_status = $2, hmrc_correlation_id = $3,
         hmrc_response = hmrc_response || $6::jsonb, updated_at = now() WHERE id = $4 AND user_id = $5`,
        [outcome, response.status, safeHmrcCorrelationId(response.headers.get("X-CorrelationId"), [nino, businessId, token]), submissionId, auth.userId, JSON.stringify(safeBody)],
      );
      if (outcome === "succeeded") return NextResponse.json({ success: true, submissionId });
      if (forwarded) return NextResponse.json({ ...safeBody, submissionId, ...(outcome === "unknown" && { outcome: "unknown" }) }, { status: response.status });
      return NextResponse.json({ error: "The update outcome is uncertain. Retrieve HMRC's period choice and reconcile history before retrying.", submissionId }, { status: 502 });
    } catch (error) {
      if (snapshotCreated) {
        try { await client.query(`UPDATE public.record_quarterly_type_submissions SET outcome = 'unknown', updated_at = now() WHERE id = $1 AND user_id = $2 AND outcome = 'pending'`, [submissionId, auth.userId]); }
        catch { /* The durable pending snapshot remains available for reconciliation. */ }
      }
      await logRecordRouteError("Quarterly period type update", error);
      return NextResponse.json({ error: snapshotCreated ? "The update outcome is uncertain. Check HMRC and reconcile history." : "Unable to prepare period type update.", ...(snapshotCreated && { submissionId }) }, { status: 502 });
    } finally {
      guard.removeListener("error", onGuardError);
      if (guardTransaction) { try { await guard.query("ROLLBACK"); } catch { guardBroken = true; } }
      guard.release(guardBroken || abort.signal.aborted);
      client.release();
      slot();
    }
  } catch (error) {
    await logRecordRouteError("Quarterly period type request", error);
    return NextResponse.json({ error: "Unable to complete period type request" }, { status: 500 });
  }
}
