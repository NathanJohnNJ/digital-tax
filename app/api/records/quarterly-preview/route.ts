import { NextRequest, NextResponse } from "next/server";
import { isValidBusinessId, isValidTaxYear, readJsonRecord } from "@/app/api/utils/hmrcValidation";
import { isIsoDate } from "@/lib/digitalRecords";
import { getRecordUser, logRecordRouteError } from "@/lib/digitalRecordsServer";
import { pool } from "@/lib/db";
import { mapSelfEmploymentQuarterlyRecords, parseQuarterlyAdjustments } from "@/lib/selfEmploymentQuarterlyRecords";
import { isQuarterlyReportingRange } from "@/lib/quarterlyReportingPeriod";
import { SELF_EMPLOYMENT_QUARTERLY_TOTALS_SQL } from "@/lib/selfEmploymentQuarterlyRecordsServer";
import { mapPropertyQuarterlyRecords, parsePropertyExtras } from "@/lib/propertyQuarterlyRecords";
import { PROPERTY_QUARTERLY_TOTALS_SQL } from "@/lib/propertyQuarterlyRecordsServer";

// This is an unadjusted record review, not an HMRC submission or calculation.
export async function GET(request: NextRequest) {
  const auth = await getRecordUser();
  if (!auth.ok) return auth.response;
  const businessId = request.nextUrl.searchParams.get("businessId");
  const fromDate = request.nextUrl.searchParams.get("fromDate");
  const toDate = request.nextUrl.searchParams.get("toDate");
  if (!isValidBusinessId(businessId) || !isIsoDate(fromDate) || !isIsoDate(toDate) || fromDate > toDate) {
    return NextResponse.json({ error: "Business and date filters are invalid" }, { status: 400 });
  }
  try {
    const result = await pool.query(SELF_EMPLOYMENT_QUARTERLY_TOTALS_SQL, [auth.userId, businessId, fromDate, toDate]);
    if (result.rows.length === 0) {
      return NextResponse.json({ error: "Active self-employment business not found for this account" }, { status: 404 });
    }
    const startYear = Number(fromDate.slice(0, 4));
    const cumulative = startYear >= 2025 && fromDate === `${startYear}-04-06`
      && toDate <= `${startYear + 1}-04-05`;
    const mapped = cumulative
      ? mapSelfEmploymentQuarterlyRecords(result.rows[0].recordBusinessId, fromDate, toDate, result.rows)
      : undefined;
    return NextResponse.json({
      fromDate, toDate, recordBusinessId: result.rows[0].recordBusinessId,
      totals: result.rows.filter((row) => row.recordType !== null)
        .map(({ recordType, category, recordCount, amountGbp }) => ({ recordType, category, recordCount, amountGbp })),
      records: result.rows.flatMap((row) => row.records ?? []),
      ...(mapped?.ok ? { cumulativePayload: mapped.payload, fingerprint: mapped.fingerprint } : {}),
      ...(mapped && !mapped.ok ? { mappingError: mapped.error } : {}),
    }, { headers: { "Cache-Control": "private, no-store" } });
  } catch (error) {
    await logRecordRouteError("quarterly preview", error);
    return NextResponse.json({ error: "Unable to review digital records" }, { status: 500 });
  }
}

// Supplementary property values go in the body and are bound to the review fingerprint.
export async function POST(request: NextRequest) {
  const auth = await getRecordUser();
  if (!auth.ok) return auth.response;
  const parsed = await readJsonRecord(request);
  if (!parsed.ok) return NextResponse.json({ error: parsed.error }, { status: 400 });
  const { businessId, businessType, taxYear, fromDate, toDate, extras, adjustments } = parsed.value;
  if (businessType === "self-employment") {
    if (!isValidBusinessId(businessId) || !isValidTaxYear(taxYear) || !isQuarterlyReportingRange(taxYear, fromDate, toDate)
      || typeof fromDate !== "string" || typeof toDate !== "string"
      || Object.keys(parsed.value).some((key) => !["businessId", "businessType", "taxYear", "fromDate", "toDate", "adjustments"].includes(key))) {
      return NextResponse.json({ error: "Self-employment preview details are invalid" }, { status: 400 });
    }
    const parsedAdjustments = parseQuarterlyAdjustments(adjustments, Number(taxYear.slice(0, 4)));
    if (!parsedAdjustments.ok) return NextResponse.json({ error: parsedAdjustments.error }, { status: 400 });
    try {
      const result = await pool.query(SELF_EMPLOYMENT_QUARTERLY_TOTALS_SQL, [auth.userId, businessId, fromDate, toDate]);
      if (!result.rows[0]) return NextResponse.json({ error: "Active self-employment business not found for this account" }, { status: 404 });
      const mapped = mapSelfEmploymentQuarterlyRecords(result.rows[0].recordBusinessId, fromDate, toDate, result.rows,
        { startYear: Number(taxYear.slice(0, 4)), adjustments: parsedAdjustments.adjustments });
      return NextResponse.json({
        fromDate, toDate, recordBusinessId: result.rows[0].recordBusinessId,
        totals: result.rows.filter((row) => row.recordType !== null)
          .map(({ recordType, category, recordCount, amountGbp }) => ({ recordType, category, recordCount, amountGbp })),
        records: result.rows.flatMap((row) => row.records ?? []),
        adjustments: parsedAdjustments.adjustments,
        ...(mapped.ok ? { cumulativePayload: mapped.payload, fingerprint: mapped.fingerprint } : { mappingError: mapped.error }),
      }, { headers: { "Cache-Control": "private, no-store" } });
    } catch (error) {
      await logRecordRouteError("self-employment quarterly preview", error);
      return NextResponse.json({ error: "Unable to review digital records" }, { status: 500 });
    }
  }
  if (!isValidBusinessId(businessId) || (businessType !== "uk-property" && businessType !== "foreign-property")
    || !isValidTaxYear(taxYear) || Number(taxYear.slice(0, 4)) < 2025
    || !isIsoDate(fromDate) || !isIsoDate(toDate) || !isQuarterlyReportingRange(taxYear, fromDate, toDate)
    || Object.keys(parsed.value).some((key) => !["businessId", "businessType", "taxYear", "fromDate", "toDate", "extras"].includes(key))) {
    return NextResponse.json({ error: "Property preview details are invalid" }, { status: 400 });
  }
  const parsedExtras = parsePropertyExtras(extras, businessType, Number(taxYear.slice(0, 4)));
  if (!parsedExtras.ok) return NextResponse.json({ error: parsedExtras.error }, { status: 400 });
  try {
    const result = await pool.query(PROPERTY_QUARTERLY_TOTALS_SQL, [auth.userId, businessId, fromDate, toDate, businessType]);
    if (!result.rows[0]) return NextResponse.json({ error: "Active property business not found for this account" }, { status: 404 });
    const mapped = mapPropertyQuarterlyRecords(
      result.rows[0].recordBusinessId, businessType, Number(taxYear.slice(0, 4)), fromDate, toDate, result.rows, parsedExtras.extras,
    );
    return NextResponse.json({
      fromDate, toDate, businessType, recordBusinessId: result.rows[0].recordBusinessId,
      totals: result.rows.filter((row) => row.recordType !== null).map(({
        recordType, category, recordCount, amountGbp, foreignPropertyId, foreignPropertyCountryCode,
      }) => ({ recordType, category, recordCount, amountGbp, foreignPropertyId, foreignPropertyCountryCode })),
      records: result.rows.flatMap((row) => row.records ?? []),
      ...(mapped.ok ? { cumulativePayload: mapped.payload, fingerprint: mapped.fingerprint } : { mappingError: mapped.error }),
    }, { headers: { "Cache-Control": "private, no-store" } });
  } catch (error) {
    await logRecordRouteError("property quarterly preview", error);
    return NextResponse.json({ error: "Unable to review property records" }, { status: 500 });
  }
}
