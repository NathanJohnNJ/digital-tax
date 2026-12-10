import { NextRequest, NextResponse } from "next/server";
import { HMRC_CONFIG } from "@/config/hmrc";
import { pool } from "@/lib/db";
import { getRecordUser, logRecordRouteError } from "@/lib/digitalRecordsServer";
import { isIsoDate, isUuid } from "@/lib/digitalRecords";
import { getCurrentHmrcAccessToken, markCurrentHmrcAuthorizationRequired } from "@/lib/hmrcTokens";
import { buildFraudPreventionHeaders } from "@/app/api/utils/buildFraudPreventionHeaders";
import { isFraudClientData } from "@/app/api/utils/hmrcFraudValidation";
import { isDetailsResponse } from "@/app/api/utils/foreignPropertyDetailsValidation";
import { createForeignProperty } from "./creation";
export { GET, PATCH } from "./history";
import {
  hmrcErrorResponse, isRecord, isValidBusinessId, isValidNino, isValidTaxYear,
  readHmrcBody, readJsonRecord, safeHmrcCorrelationId,
} from "@/app/api/utils/hmrcValidation";

export async function POST(request: NextRequest) {
  const auth = await getRecordUser();
  if (!auth.ok) return auth.response;
  const parsed = await readJsonRecord(request);
  if (!parsed.ok) return NextResponse.json({ error: parsed.error }, { status: 400 });
  const { action, nino, businessId, taxYear, clientData, property, attemptId } = parsed.value;
  if ((action !== "retrieve" && action !== "create") || !isValidNino(nino)
    || !isValidBusinessId(businessId) || !isValidTaxYear(taxYear) || Number(taxYear.slice(0, 4)) < 2026
    || !isFraudClientData(clientData)
    || Object.keys(parsed.value).some((key) => !["action", "nino", "businessId", "taxYear", "clientData", "property", "attemptId"].includes(key))
    || (action === "retrieve" && (property !== undefined || attemptId !== undefined))
    || (action === "create" && !isUuid(attemptId))) {
    return NextResponse.json({ error: "Foreign property request is invalid" }, { status: 400 });
  }

  if (action === "create") {
    if (!isRecord(property)
      || Object.keys(property).some((key) => !["propertyName", "countryCode", "endDate", "endReason"].includes(key))
      || typeof property.propertyName !== "string" || !property.propertyName.trim()
      || property.propertyName.length > 105 || /[\r\n]/.test(property.propertyName)
      || typeof property.countryCode !== "string" || !/^[A-Z]{3}$/.test(property.countryCode)
      || (property.endDate === undefined) !== (property.endReason === undefined)
      || (property.endDate !== undefined && (!isIsoDate(property.endDate)
        || property.endDate < `${taxYear.slice(0, 4)}-04-06`
        || property.endDate > `${Number(taxYear.slice(0, 4)) + 1}-04-05`
        || (property.endReason !== "no-longer-renting-property-out" && property.endReason !== "disposal")))) {
      return NextResponse.json({ error: "Foreign property details are invalid" }, { status: 400 });
    }
  }

  let recordBusinessId: string;
  try {
    const business = await pool.query(
      `SELECT id::text AS id FROM public.record_businesses
       WHERE user_id = $1 AND hmrc_business_id = $2 AND type_of_business = 'foreign-property' AND is_active = true`,
      [auth.userId, businessId],
    );
    if (!business.rows[0]) return NextResponse.json({ error: "Active foreign-property business not found for this account" }, { status: 404 });
    recordBusinessId = business.rows[0].id;
  } catch (error) {
    await logRecordRouteError("foreign property business lookup", error);
    return NextResponse.json({ error: "Unable to verify this business" }, { status: 500 });
  }

  if (action === "create") {
    // Both are validated above; keep the transmitted payload exactly as reviewed.
    return createForeignProperty(request, {
      userId: auth.userId, recordBusinessId, nino, businessId, taxYear,
      attemptId: attemptId as string,
      property: property as { propertyName: string; countryCode: string; endDate?: string; endReason?: string },
      clientData,
    });
  }

  try {
    const headers = await buildFraudPreventionHeaders(clientData, request);
    const tokenResult = await getCurrentHmrcAccessToken();
    if (!tokenResult.ok) return NextResponse.json({ error: tokenResult.error }, { status: tokenResult.status });
    const token = tokenResult.accessToken;
    const response = await fetch(
      `${HMRC_CONFIG.testApiUrl}/individuals/business/property/foreign/${nino}/${businessId}/details/${taxYear}`,
      {
        method: "GET",
        headers: {
          Accept: "application/vnd.hmrc.6.0+json", Authorization: `Bearer ${token}`,
          ...headers, "Gov-Test-Scenario": "STATEFUL",
        },
      },
    );
    const body = readHmrcBody(await response.text());
    if (!response.ok) {
      const forwarded = await hmrcErrorResponse(
        response.status, body, "foreign property details", [nino, businessId, token],
        response.headers.get("X-CorrelationId"), markCurrentHmrcAuthorizationRequired,
      );
      return forwarded;
    }
    if (response.status !== 200 || !isDetailsResponse(body)) {
      console.error("HMRC foreign property details returned an unexpected success response", {
        status: response.status,
        correlationId: safeHmrcCorrelationId(response.headers.get("X-CorrelationId"), [nino, businessId, token]),
      });
      return NextResponse.json({
        error: "HMRC returned unexpected foreign property details.",
      }, { status: 502 });
    }
    return NextResponse.json(body);
  } catch (error) {
    console.error("HMRC foreign property details request could not be completed", {
      errorName: error instanceof Error ? error.name : "UnknownError",
    });
    return NextResponse.json({
      error: "Unable to reach HMRC",
    }, { status: 502 });
  }
}
