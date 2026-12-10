import { createHash } from "node:crypto";
import { NextRequest, NextResponse } from "next/server";
import { pool } from "@/lib/db";
import { tryAcquireSubmissionSlot } from "@/lib/recordSubmissionGuard";
import { logRecordRouteError } from "@/lib/digitalRecordsServer";
import { isUuid } from "@/lib/digitalRecords";
import { getCurrentHmrcAccessToken, markCurrentHmrcAuthorizationRequired } from "@/lib/hmrcTokens";
import { HMRC_CONFIG } from "@/config/hmrc";
import { buildFraudPreventionHeaders } from "@/app/api/utils/buildFraudPreventionHeaders";
import { hmrcErrorResponse, isRecord, readHmrcBody, safeHmrcCorrelationId } from "@/app/api/utils/hmrcValidation";

const environment = "sandbox";
const unknownMessage = "The property creation outcome is unknown. Check HMRC and independent evidence before retrying.";

type Property = { propertyName: string; countryCode: string; endDate?: string; endReason?: string };
type Creation = {
  userId: string; recordBusinessId: string; nino: string; businessId: string;
  taxYear: string; attemptId: string; property: Property; clientData: Parameters<typeof buildFraudPreventionHeaders>[0];
};

// Use a single lock for the business across all tax years. The pending insert
// is committed on a separate connection before any request is sent.
export async function createForeignProperty(request: NextRequest, input: Creation) {
  const { userId, recordBusinessId, nino, businessId, taxYear, attemptId, property, clientData } = input;
  const key = createHash("sha256").update(JSON.stringify([
    nino, businessId, taxYear, property.propertyName, property.countryCode, property.endDate ?? null, property.endReason ?? null,
  ])).digest("hex");
  const propertyKey = createHash("sha256").update(JSON.stringify([
    recordBusinessId, property.countryCode, property.propertyName.trim().toLowerCase(),
  ])).digest("hex");
  const slot = tryAcquireSubmissionSlot();
  if (!slot) return NextResponse.json({ error: "Creation service is busy. Please try again." }, { status: 503 });
  let client;
  let guard;
  try { client = await pool.connect(); guard = await pool.connect(); }
  catch (error) {
    client?.release(); slot();
    await logRecordRouteError("foreign property creation connection", error);
    return NextResponse.json({ error: "Unable to prepare property creation" }, { status: 500 });
  }
  let guardTransaction = false;
  let guardBroken = false;
  let snapshotCreated = false;
  let sent = false;
  const abort = new AbortController();
  const onGuardError = () => abort.abort();
  guard.on("error", onGuardError);
  try {
    await guard.query("BEGIN"); guardTransaction = true;
    const lock = await guard.query("SELECT pg_try_advisory_xact_lock(hashtext($1), hashtext($2)) AS acquired",
      [userId, `foreign-property-creation:${recordBusinessId}:${environment}`]);
    if (!lock.rows[0]?.acquired) return NextResponse.json({ error: "Another property creation or reconciliation is in progress." }, { status: 409 });

    const existing = await client.query(
      `SELECT request_key AS "requestKey", outcome, property_id::text AS "propertyId"
       FROM public.record_foreign_property_creations WHERE id = $1 AND user_id = $2`,
      [attemptId, userId],
    );
    if (existing.rows[0]) {
      const previous = existing.rows[0];
      if (previous.requestKey === key && previous.outcome === "succeeded" && isUuid(previous.propertyId)) {
        return NextResponse.json({ propertyId: previous.propertyId, attemptId, previouslyCreated: true });
      }
      return NextResponse.json({ error: "This attempt reference has already been used. Review creation history." }, { status: 409 });
    }

    const blocked = await client.query(
      `SELECT id FROM public.record_foreign_property_creations
       WHERE user_id = $1 AND record_business_id = $2 AND environment = $3
         AND outcome IN ('pending', 'unknown') AND reconciliation_decision IS NULL LIMIT 1`,
      [userId, recordBusinessId, environment],
    );
    if (blocked.rows[0]) return NextResponse.json({ error: "An unresolved creation blocks further attempts. Review creation history." }, { status: 409 });

    const duplicate = await client.query(
      `SELECT id::text AS id, outcome, request_key AS "requestKey", property_id::text AS "propertyId", reconciliation_decision AS decision
       FROM public.record_foreign_property_creations
       WHERE user_id = $1 AND record_business_id = $2 AND environment = $3 AND property_key = $4
         AND (outcome = 'succeeded' OR reconciliation_decision = 'received')
       ORDER BY created_at DESC LIMIT 1`,
      [userId, recordBusinessId, environment, propertyKey],
    );
    if (duplicate.rows[0]) {
      const previous = duplicate.rows[0];
      if (previous.outcome === "succeeded" && previous.requestKey === key && isUuid(previous.propertyId)) {
        return NextResponse.json({ propertyId: previous.propertyId, attemptId: previous.id, previouslyCreated: true });
      }
      return NextResponse.json({ error: "A property with this name and country was previously created or marked received by you. Check HMRC and history before proceeding." }, { status: 409 });
    }

    // Prepare trusted headers and authorization before recording an attempt.
    const headers = await buildFraudPreventionHeaders(clientData, request);
    const tokenResult = await getCurrentHmrcAccessToken();
    if (!tokenResult.ok) return NextResponse.json({ error: tokenResult.error }, { status: tokenResult.status });
    const token = tokenResult.accessToken;
    const inserted = await client.query(
      `INSERT INTO public.record_foreign_property_creations
         (id, user_id, record_business_id, environment, tax_year, payload, request_key, property_key)
       VALUES ($1, $2, $3, $4, $5, $6::jsonb, $7, $8)
       ON CONFLICT DO NOTHING RETURNING id`,
      [attemptId, userId, recordBusinessId, environment, taxYear, JSON.stringify(property), key, propertyKey],
    );
    if (!inserted.rows[0]) return NextResponse.json({ error: "Creation is blocked or the attempt reference is already in use. Review history." }, { status: 409 });
    snapshotCreated = true;
    await guard.query("SELECT 1");
    if (abort.signal.aborted) throw new Error("Creation guard unavailable");
    sent = true;
    const response = await fetch(
      `${HMRC_CONFIG.testApiUrl}/individuals/business/property/foreign/${nino}/${businessId}/details/${taxYear}`,
      { method: "POST", headers: { Accept: "application/vnd.hmrc.6.0+json", Authorization: `Bearer ${token}`,
        "Content-Type": "application/json", ...headers, "Gov-Test-Scenario": "STATEFUL" },
      body: JSON.stringify(property), redirect: "manual", signal: AbortSignal.any([abort.signal, AbortSignal.timeout(60000)]) },
    );
    const body = readHmrcBody(await response.text());
    const succeeded = response.status === 200 && isRecord(body) && isUuid(body.propertyId)
      && Object.keys(body).every((key) => key === "propertyId");
    const unknown = response.status < 400 ? !succeeded : response.status === 408 || response.status >= 500;
    const outcome = succeeded ? "succeeded" : unknown ? "unknown" : "failed";
    const correlationId = safeHmrcCorrelationId(response.headers.get("X-CorrelationId"), [nino, businessId, token, property.propertyName]);
    const updated = await client.query(
      `UPDATE public.record_foreign_property_creations
       SET outcome = $3, hmrc_status = $4, hmrc_correlation_id = $5, property_id = $6, updated_at = now()
       WHERE id = $1 AND user_id = $2 AND outcome = 'pending' AND reconciliation_decision IS NULL RETURNING id`,
      [attemptId, userId, outcome, response.status, correlationId ?? null, succeeded ? body.propertyId : null],
    );
    if (!updated.rows[0]) throw new Error("Creation evidence could not be updated");
    if (succeeded) return NextResponse.json({ propertyId: body.propertyId, attemptId });
    if (response.status < 400) return NextResponse.json({ error: unknownMessage, outcome: "unknown", attemptId }, { status: 502 });
    const forwarded = await hmrcErrorResponse(response.status, body, "foreign property details",
      [nino, businessId, token, property.propertyName], response.headers.get("X-CorrelationId"), markCurrentHmrcAuthorizationRequired);
    if (!unknown) return forwarded;
    return NextResponse.json({ ...await forwarded.json(), error: unknownMessage, outcome: "unknown", attemptId },
      { status: response.status, headers: forwarded.headers });
  } catch (error) {
    await logRecordRouteError("foreign property creation", error);
    // A pending row is deliberately retained even if the guard or persistence
    // fails; a lost insert acknowledgement must never lead to an unguarded send.
    return NextResponse.json({
      error: snapshotCreated ? unknownMessage : "Unable to prepare property creation. Review history before retrying.",
      ...(snapshotCreated && { outcome: "unknown", attemptId }),
    }, { status: snapshotCreated && sent ? 502 : 500 });
  } finally {
    guard.removeListener("error", onGuardError);
    if (guardTransaction) { try { await guard.query("ROLLBACK"); } catch { guardBroken = true; } }
    guard.release(guardBroken || abort.signal.aborted);
    client.release();
    slot();
  }
}
