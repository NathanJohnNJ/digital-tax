import { NextRequest, NextResponse } from "next/server";
import { HMRC_CONFIG } from "@/config/hmrc";
import { pool } from "@/lib/db";
import { getRecordUser, logRecordRouteError } from "@/lib/digitalRecordsServer";
import { isIsoDate, isUuid } from "@/lib/digitalRecords";
import { getCurrentHmrcAccessToken, markCurrentHmrcAuthorizationRequired } from "@/lib/hmrcTokens";
import { buildFraudPreventionHeaders } from "@/app/api/utils/buildFraudPreventionHeaders";
import { isFraudClientData } from "@/app/api/utils/hmrcFraudValidation";
import { hmrcErrorResponse, isRecord, isValidBusinessId, isValidNino, isValidTaxYear, readHmrcBody, readJsonRecord } from "@/app/api/utils/hmrcValidation";

export async function POST(request: NextRequest) {
  const auth = await getRecordUser();
  if (!auth.ok) return auth.response;
  const parsed = await readJsonRecord(request);
  if (!parsed.ok) return NextResponse.json({ error: parsed.error }, { status: 400 });
  const { nino, businessId, businessType, taxYear, clientData } = parsed.value;
  if (!isValidNino(nino) || !isValidBusinessId(businessId)
    || (businessType !== "uk-property" && businessType !== "foreign-property")
    || !isValidTaxYear(taxYear) || Number(taxYear.slice(0, 4)) < 2025
    || !isFraudClientData(clientData)
    || Object.keys(parsed.value).some((key) => !["nino", "businessId", "businessType", "taxYear", "clientData"].includes(key))) {
    return NextResponse.json({ error: "Property history request is invalid" }, { status: 400 });
  }
  try {
    const business = await pool.query(
      `SELECT id FROM public.record_businesses WHERE user_id = $1 AND hmrc_business_id = $2
       AND type_of_business = $3 AND is_active = true`,
      [auth.userId, businessId, businessType],
    );
    if (!business.rows[0]) return NextResponse.json({ error: "Active property business not found for this account" }, { status: 404 });
    const fraudHeaders = await buildFraudPreventionHeaders(clientData, request);
    const tokenResult = await getCurrentHmrcAccessToken();
    if (!tokenResult.ok) return NextResponse.json({ error: tokenResult.error }, { status: tokenResult.status });
    const token = tokenResult.accessToken;
    const response = await fetch(
      `${HMRC_CONFIG.testApiUrl}/individuals/business/property/${businessType === "uk-property" ? "uk" : "foreign"}/${nino}/${businessId}/cumulative/${taxYear}`,
      { headers: { Accept: "application/vnd.hmrc.6.0+json", Authorization: `Bearer ${token}`, ...fraudHeaders, "Gov-Test-Scenario": "STATEFUL" }, signal: AbortSignal.timeout(60000) },
    );
    const body = readHmrcBody(await response.text());
    if (!response.ok) return hmrcErrorResponse(
      response.status, body, "property quarterly history", [nino, businessId, token],
      response.headers.get("X-CorrelationId"), markCurrentHmrcAuthorizationRequired,
    );
    const validBase = isRecord(body) && typeof body.submittedOn === "string" && !Number.isNaN(Date.parse(body.submittedOn))
      && isIsoDate(body.fromDate) && isIsoDate(body.toDate) && body.fromDate <= body.toDate;
    const validProperty = validBase && (businessType === "uk-property" ? isRecord(body.ukProperty)
      : Array.isArray(body.foreignProperty) && body.foreignProperty.every((property: unknown) =>
        isRecord(property) && (Number(taxYear.slice(0, 4)) === 2025
          ? typeof property.countryCode === "string" && /^[A-Z]{3}$/.test(property.countryCode)
          : isUuid(property.propertyId))));
    if (response.status !== 200 || !validProperty) {
      return NextResponse.json({ error: "HMRC returned an unexpected property summary." }, { status: 502 });
    }
    return NextResponse.json(body, { headers: { "Cache-Control": "private, no-store" } });
  } catch (error) {
    await logRecordRouteError("property quarterly history", error);
    return NextResponse.json({ error: "Unable to retrieve the property summary" }, { status: 502 });
  }
}
