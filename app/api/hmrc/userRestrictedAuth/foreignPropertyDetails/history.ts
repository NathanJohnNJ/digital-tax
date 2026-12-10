import { NextRequest, NextResponse } from "next/server";
import { pool } from "@/lib/db";
import { getRecordUser, logRecordRouteError } from "@/lib/digitalRecordsServer";
import { isUuid } from "@/lib/digitalRecords";
import { isValidBusinessId, readJsonRecord } from "@/app/api/utils/hmrcValidation";

// Local evidence only: unresolved attempts appear before bounded recent history.
export async function GET(request: NextRequest) {
  const auth = await getRecordUser();
  if (!auth.ok) return auth.response;
  const params = request.nextUrl.searchParams;
  const businessId = params.get("businessId");
  if (!isValidBusinessId(businessId) || [...params.keys()].some((key) => key !== "businessId") || params.getAll("businessId").length !== 1) {
    return NextResponse.json({ error: "Business ID is invalid" }, { status: 400 });
  }
  try {
    const result = await pool.query(
      `SELECT c.id::text AS "attemptId", c.tax_year AS "taxYear", c.payload, c.outcome,
              c.hmrc_status AS "hmrcStatus", c.hmrc_correlation_id AS "correlationId",
              c.property_id::text AS "propertyId", c.reconciliation_decision AS "reconciliationDecision",
              c.reconciliation_note AS "reconciliationNote", c.reconciled_at AS "reconciledAt",
              c.created_at AS "createdAt"
       FROM public.record_foreign_property_creations c
       JOIN public.record_businesses b ON b.id = c.record_business_id AND b.user_id = c.user_id
       WHERE c.user_id = $1 AND b.hmrc_business_id = $2 AND b.type_of_business = 'foreign-property' AND c.environment = 'sandbox'
       ORDER BY (c.outcome IN ('pending', 'unknown') AND c.reconciliation_decision IS NULL) DESC, c.created_at DESC
       LIMIT 100`,
      [auth.userId, businessId],
    );
    return NextResponse.json({ attempts: result.rows }, { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    await logRecordRouteError("foreign property creation history", error);
    return NextResponse.json({ error: "Unable to load creation history. Creating is disabled until history is available." }, { status: 500 });
  }
}

export async function PATCH(request: NextRequest) {
  const auth = await getRecordUser();
  if (!auth.ok) return auth.response;
  const parsed = await readJsonRecord(request);
  if (!parsed.ok) return NextResponse.json({ error: parsed.error }, { status: 400 });
  const { businessId, attemptId, decision, note, confirmed } = parsed.value;
  if (!isValidBusinessId(businessId) || !isUuid(attemptId)
    || (decision !== "received" && decision !== "not-received")
    || typeof note !== "string" || !note.trim() || note.trim().length > 500 || confirmed !== true
    || /\b[A-Z]{2}\s?\d{2}\s?\d{2}\s?\d{2}\s?[A-D]\b/i.test(note)
    || /\bbearer\s+\S+/i.test(note)
    || Object.keys(parsed.value).some((key) => !["businessId", "attemptId", "decision", "note", "confirmed"].includes(key))) {
    return NextResponse.json({ error: "A decision, explanation and confirmation are required. Do not include National Insurance numbers or credentials." }, { status: 400 });
  }
  let client;
  let transaction = false;
  let broken = false;
  try {
    client = await pool.connect();
    const lookup = await client.query(
      `SELECT c.record_business_id::text AS "recordBusinessId" FROM public.record_foreign_property_creations c
       JOIN public.record_businesses b ON b.id = c.record_business_id AND b.user_id = c.user_id
       WHERE c.id = $1 AND c.user_id = $2 AND b.hmrc_business_id = $3
         AND b.type_of_business = 'foreign-property' AND c.environment = 'sandbox'`,
      [attemptId, auth.userId, businessId],
    );
    if (!lookup.rows[0]) return NextResponse.json({ error: "Creation attempt not found" }, { status: 404 });
    await client.query("BEGIN"); transaction = true;
    const lock = await client.query("SELECT pg_try_advisory_xact_lock(hashtext($1), hashtext($2)) AS acquired",
      [auth.userId, `foreign-property-creation:${lookup.rows[0].recordBusinessId}:sandbox`]);
    if (!lock.rows[0]?.acquired) return NextResponse.json({ error: "A property creation or reconciliation is in progress." }, { status: 409 });
    const updated = await client.query(
      `UPDATE public.record_foreign_property_creations
       SET reconciliation_decision = $3, reconciliation_note = $4, reconciled_at = now(), updated_at = now()
       WHERE id = $1 AND user_id = $2 AND environment = 'sandbox'
         AND outcome IN ('pending', 'unknown') AND reconciliation_decision IS NULL
         AND (outcome = 'unknown' OR created_at <= now() - interval '2 minutes')
       RETURNING id`,
      [attemptId, auth.userId, decision, note.trim()],
    );
    if (!updated.rows[0]) return NextResponse.json({ error: "This attempt is not ready to reconcile or was already reconciled. Pending attempts require at least two minutes." }, { status: 409 });
    await client.query("COMMIT"); transaction = false;
    return NextResponse.json({ reconciled: true });
  } catch (error) {
    await logRecordRouteError("foreign property creation reconciliation", error);
    return NextResponse.json({ error: "Unable to reconcile creation. Review history before trying again." }, { status: 500 });
  } finally {
    if (client && transaction) { try { await client.query("ROLLBACK"); } catch { broken = true; } }
    client?.release(broken);
  }
}
