import { NextRequest, NextResponse } from "next/server";
import { pool } from "@/lib/db";
import { isIsoDate, isUuid, parseDigitalRecordInput, RECORD_CATEGORIES } from "@/lib/digitalRecords";
import {
  findRecordBusiness,
  getRecordUser,
  logRecordRouteError,
  RECORD_COLUMNS,
  withRecordTransaction,
} from "@/lib/digitalRecordsServer";
import { readJsonRecord } from "@/app/api/utils/hmrcValidation";
import { isValidTaxYear } from "@/app/api/utils/hmrcValidation";

export async function GET(request: NextRequest) {
  const auth = await getRecordUser();
  if (!auth.ok) return auth.response;

  const url = request.nextUrl;
  const businessId = url.searchParams.get("businessId");
  const fromDate = url.searchParams.get("fromDate");
  const toDate = url.searchParams.get("toDate");
  const taxYear = url.searchParams.get("taxYear");
  const recordType = url.searchParams.get("recordType");
  const category = url.searchParams.get("category");
  const search = url.searchParams.get("q")?.trim() ?? "";
  const status = url.searchParams.get("status") ?? "active";
  const limitValue = Number(url.searchParams.get("limit") ?? "50");
  const offsetValue = Number(url.searchParams.get("offset") ?? "0");

  if (
    (businessId !== null && !isUuid(businessId))
    || (taxYear !== null && (!isValidTaxYear(taxYear) || fromDate !== null || toDate !== null))
    || (fromDate !== null && !isIsoDate(fromDate))
    || (toDate !== null && !isIsoDate(toDate))
    || (fromDate !== null && toDate !== null && fromDate > toDate)
    || (recordType !== null && recordType !== "income" && recordType !== "expense")
    || (category !== null && !Object.values(RECORD_CATEGORIES).some((types) =>
      Object.values(types).some((categories) => categories.includes(category))))
    || search.length > 120
    || !["active", "archived", "all"].includes(status)
    || !Number.isInteger(limitValue)
    || limitValue < 1
    || limitValue > 100
    || !Number.isInteger(offsetValue)
    || offsetValue < 0
    || offsetValue > 100000
  ) {
    return NextResponse.json({ error: "Record filters are invalid" }, { status: 400 });
  }

  const values: unknown[] = [auth.userId];
  const predicates = ["r.user_id = $1"];
  if (status === "active") predicates.push("r.archived_at IS NULL");
  if (status === "archived") predicates.push("r.archived_at IS NOT NULL");
  if (taxYear !== null) {
    const startYear = Number(taxYear.slice(0, 4));
    values.push(`${startYear}-04-06`);
    predicates.push(`r.record_date >= $${values.length}`);
    values.push(`${startYear + 1}-04-05`);
    predicates.push(`r.record_date <= $${values.length}`);
  }
  for (const [column, value] of [
    ["r.record_business_id =", businessId],
    ["r.record_date >=", fromDate],
    ["r.record_date <=", toDate],
    ["r.record_type =", recordType],
    ["r.category =", category],
  ] as const) {
    if (value !== null) {
      values.push(value);
      predicates.push(`${column} $${values.length}`);
    }
  }
  if (search) {
    values.push(`%${search}%`);
    predicates.push(`(r.description ILIKE $${values.length} OR r.category ILIKE $${values.length} OR r.source_amount::text ILIKE $${values.length})`);
  }
  values.push(limitValue + 1, offsetValue);

  try {
    const result = await pool.query(
      `
        SELECT ${RECORD_COLUMNS},
          EXISTS (
            SELECT 1 FROM public.record_submission_items i
            WHERE i.user_id = r.user_id AND i.digital_record_id = r.id
          ) AS "hasSubmission",
          (
            SELECT MAX(i.record_version) FROM public.record_submission_items i
            WHERE i.user_id = r.user_id AND i.digital_record_id = r.id
          ) AS "submittedVersion"
        FROM public.digital_records
        AS r WHERE ${predicates.join(" AND ")}
        ORDER BY r.record_date DESC, r.id DESC
        LIMIT $${values.length - 1} OFFSET $${values.length}
      `,
      values,
    );
    const hasMore = result.rows.length > limitValue;
    return NextResponse.json({
      records: hasMore ? result.rows.slice(0, limitValue) : result.rows,
      nextOffset: hasMore ? offsetValue + limitValue : null,
    }, { headers: { "Cache-Control": "private, no-store" } });
  } catch (error) {
    await logRecordRouteError("list", error);
    return NextResponse.json({ error: "Unable to load digital records" }, { status: 500 });
  }
}

export async function POST(request: NextRequest) {
  const auth = await getRecordUser();
  if (!auth.ok) return auth.response;
  const parsed = await readJsonRecord(request);
  if (!parsed.ok) return NextResponse.json({ error: parsed.error }, { status: 400 });

  const businessId = parsed.value.recordBusinessId;
  if (!isUuid(businessId)) {
    return NextResponse.json({ error: "A verified HMRC business is required" }, { status: 400 });
  }
  let business;
  try {
    business = await findRecordBusiness(auth.userId, businessId);
  } catch (error) {
    await logRecordRouteError("business lookup", error);
    return NextResponse.json({ error: "Unable to verify this HMRC business" }, { status: 500 });
  }
  if (!business) {
    return NextResponse.json({ error: "HMRC business was not found for this account" }, { status: 404 });
  }

  const recordInput = parseDigitalRecordInput(parsed.value, business.type_of_business);
  if (!recordInput.ok) return NextResponse.json({ error: recordInput.error }, { status: 400 });
  const record = recordInput.value;

  try {
    const created = await withRecordTransaction(async (client) => {
      const result = await client.query(
        `
          INSERT INTO public.digital_records (
            user_id, record_business_id, record_date, record_type, category, description,
            source_amount, source_currency, amount_gbp, exchange_rate, exchange_rate_date,
            exchange_rate_source, foreign_property_id, foreign_property_country_code
          )
          VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14)
          RETURNING ${RECORD_COLUMNS}
        `,
        [
          auth.userId,
          business.id,
          record.recordDate,
          record.recordType,
          record.category,
          record.description,
          record.sourceAmount,
          record.sourceCurrency,
          record.amountGbp,
          record.exchangeRate,
          record.exchangeRateDate,
          record.exchangeRateSource,
          record.foreignPropertyId,
          record.foreignPropertyCountryCode,
        ],
      );
      const createdRecord = result.rows[0];
      if (!createdRecord) throw new Error("Database did not return the created record");
      await client.query(
        `
          INSERT INTO public.digital_record_history
            (user_id, digital_record_id, record_version, action, snapshot)
          VALUES ($1, $2, $3, 'created', $4::jsonb)
        `,
        [auth.userId, createdRecord.id, createdRecord.version, JSON.stringify(createdRecord)],
      );
      return createdRecord;
    });
    return NextResponse.json({ record: created }, { status: 201 });
  } catch (error) {
    await logRecordRouteError("create", error);
    return NextResponse.json({ error: "Unable to save digital record" }, { status: 500 });
  }
}
