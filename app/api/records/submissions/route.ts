import { NextRequest, NextResponse } from "next/server";
import { pool } from "@/lib/db";
import { isUuid } from "@/lib/digitalRecords";
import { getRecordUser, logRecordRouteError } from "@/lib/digitalRecordsServer";
import { isValidBusinessId, isValidTaxYear, readJsonRecord } from "@/app/api/utils/hmrcValidation";

export async function GET(request: NextRequest) {
  const auth = await getRecordUser();
  if (!auth.ok) return auth.response;
  const businessId = request.nextUrl.searchParams.get("businessId");
  const taxYear = request.nextUrl.searchParams.get("taxYear");
  if (!isValidBusinessId(businessId) || !isValidTaxYear(taxYear)) {
    return NextResponse.json({ error: "Business or tax year is invalid" }, { status: 400 });
  }
  try {
    const result = await pool.query(
      `SELECT s.id::text AS "submissionId", s.period_start::text AS "fromDate",
              s.period_end::text AS "toDate", s.outcome, s.hmrc_status AS "hmrcStatus",
              s.created_at AS "createdAt", s.payload, s.hmrc_response->'reconciliation' AS reconciliation,
              s.hmrc_response->'propertySupplementaryValues' AS "propertySupplementaryValues",
              s.hmrc_response->'quarterlyAdjustments' AS "quarterlyAdjustments",
              s.hmrc_response->>'periodId' AS "periodId"
       FROM public.record_submission_snapshots s
       JOIN public.record_businesses b ON b.id = s.record_business_id AND b.user_id = s.user_id
       WHERE s.user_id = $1 AND b.hmrc_business_id = $2 AND s.tax_year = $3
       ORDER BY s.created_at DESC, s.id DESC LIMIT 100`,
      [auth.userId, businessId, taxYear],
    );
    return NextResponse.json({ submissions: result.rows }, { headers: { "Cache-Control": "private, no-store" } });
  } catch (error) {
    await logRecordRouteError("submission history", error);
    return NextResponse.json({ error: "Unable to load submission history" }, { status: 500 });
  }
}

export async function POST(request: NextRequest) {
  const auth = await getRecordUser();
  if (!auth.ok) return auth.response;
  const parsed = await readJsonRecord(request);
  if (!parsed.ok) return NextResponse.json({ error: parsed.error }, { status: 400 });
  const { submissionId, decision, note, confirm } = parsed.value;
  if (!isUuid(submissionId) || (decision !== "received" && decision !== "not-received")
    || typeof note !== "string" || note.trim().length === 0 || note.length > 500 || confirm !== true
    || Object.keys(parsed.value).some((key) => !["submissionId", "decision", "note", "confirm"].includes(key))) {
    return NextResponse.json({ error: "A checked outcome and explanation are required" }, { status: 400 });
  }
  let client;
  try {
    client = await pool.connect();
    const lookup = await client.query(
      `SELECT b.hmrc_business_id AS "businessId", s.tax_year AS "taxYear"
       FROM public.record_submission_snapshots s
       JOIN public.record_businesses b ON b.id = s.record_business_id AND b.user_id = s.user_id
       WHERE s.id = $1 AND s.user_id = $2`,
      [submissionId, auth.userId],
    );
    if (!lookup.rows[0]) return NextResponse.json({ error: "Submission not found" }, { status: 404 });
    const { businessId, taxYear } = lookup.rows[0];
    const lockKey = `${businessId}:${taxYear}`;
    await client.query("BEGIN");
    let finished = false;
    try {
      const lock = await client.query(
        "SELECT pg_try_advisory_xact_lock(hashtext($1), hashtext($2)) AS acquired", [auth.userId, lockKey],
      );
      if (!lock.rows[0]?.acquired) {
        return NextResponse.json({ error: "A submission is still in progress" }, { status: 409 });
      }
      const result = await client.query(
        `UPDATE public.record_submission_snapshots
         SET hmrc_response = coalesce(hmrc_response, '{}'::jsonb) ||
               jsonb_build_object('reconciliation', jsonb_build_object(
                 'decision', $3::text, 'note', $4::text, 'checkedAt', now())),
             updated_at = now()
         WHERE id = $1 AND user_id = $2 AND outcome IN ('pending', 'unknown')
           AND hmrc_response->'reconciliation' IS NULL
         RETURNING id`,
        [submissionId, auth.userId, decision, note.trim()],
      );
      if (!result.rows[0]) return NextResponse.json({ error: "This submission cannot be reconciled" }, { status: 409 });
      await client.query("COMMIT");
      finished = true;
      return NextResponse.json({ success: true });
    } finally {
      if (!finished) {
        try {
          await client.query("ROLLBACK");
        } catch {
          client.release(true);
          client = undefined;
        }
      }
    }
  } catch (error) {
    await logRecordRouteError("submission reconciliation", error);
    return NextResponse.json({ error: "Unable to record the reconciliation" }, { status: 500 });
  } finally {
    client?.release();
  }
}
