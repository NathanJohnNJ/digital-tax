import { NextRequest, NextResponse } from "next/server";
import { HMRC_CONFIG } from "@/config/hmrc";
import { pool } from "@/lib/db";
import { getRecordUser, logRecordRouteError } from "@/lib/digitalRecordsServer";
import { getCurrentHmrcAccessToken, markCurrentHmrcAuthorizationRequired } from "@/lib/hmrcTokens";
import { buildFraudPreventionHeaders } from "@/app/api/utils/buildFraudPreventionHeaders";
import { isFraudClientData } from "@/app/api/utils/hmrcFraudValidation";
import { bsasSummaryFingerprint, isBsasList, isBsasSummary } from "@/app/api/utils/bsasValidation";
import {
  hmrcErrorResponse, isRecord, isValidBusinessId, isValidCalculationId, isValidNino,
  isValidTaxYear, readHmrcBody, readJsonRecord, safeHmrcCorrelationId,
} from "@/app/api/utils/hmrcValidation";

type BusinessType = "self-employment" | "uk-property" | "foreign-property";
function isBusinessType(value: unknown): value is BusinessType {
  return value === "self-employment" || value === "uk-property" || value === "foreign-property";
}

export async function POST(request: NextRequest) {
  const auth = await getRecordUser();
  if (!auth.ok) return auth.response;
  const parsed = await readJsonRecord(request);
  if (!parsed.ok) return NextResponse.json({ error: parsed.error }, { status: 400 });
  const { action, nino, businessId, businessType, taxYear, calculationId, clientData } = parsed.value;
  if ((action !== "trigger" && action !== "list" && action !== "retrieve")
    || !isValidNino(nino) || !isValidBusinessId(businessId) || !isBusinessType(businessType)
    || !isValidTaxYear(taxYear) || Number(taxYear.slice(0, 4)) < 2025
    || !isFraudClientData(clientData)
    || (action === "retrieve" ? !isValidCalculationId(calculationId) : calculationId !== undefined)
    || Object.keys(parsed.value).some((key) => ![
      "action", "nino", "businessId", "businessType", "taxYear", "calculationId", "clientData",
    ].includes(key))) {
    return NextResponse.json({ error: "Business source summary request is invalid" }, { status: 400 });
  }
  try {
    const business = await pool.query(
      `SELECT id FROM public.record_businesses
       WHERE user_id = $1 AND hmrc_business_id = $2 AND type_of_business = $3 AND is_active = true`,
      [auth.userId, businessId, businessType],
    );
    if (!business.rows[0]) return NextResponse.json({ error: "Active business not found for this account" }, { status: 404 });
  } catch (error) {
    await logRecordRouteError("BSAS business lookup", error);
    return NextResponse.json({ error: "Unable to verify this business" }, { status: 500 });
  }

  let attempted = false;
  try {
    const fraudHeaders = await buildFraudPreventionHeaders(clientData, request);
    const tokenResult = await getCurrentHmrcAccessToken();
    if (!tokenResult.ok) return NextResponse.json({ error: tokenResult.error }, { status: tokenResult.status });
    const token = tokenResult.accessToken;
    const base = `${HMRC_CONFIG.testApiUrl}/individuals/self-assessment/adjustable-summary/${nino}`;
    const url = action === "trigger" ? `${base}/trigger`
      : action === "list" ? `${base}/${taxYear}?${new URLSearchParams({ businessId, typeOfBusiness: businessType })}`
        : `${base}/${businessType}/${calculationId}/${taxYear}`;
    const startYear = Number(taxYear.slice(0, 4));
    const payload = {
      accountingPeriod: { startDate: `${startYear}-04-06`, endDate: `${startYear + 1}-04-05` },
      typeOfBusiness: businessType, businessId,
    };
    attempted = true;
    const response = await fetch(url, {
      method: action === "trigger" ? "POST" : "GET",
      headers: {
        Accept: "application/vnd.hmrc.7.0+json", Authorization: `Bearer ${token}`,
        ...(action === "trigger" && { "Content-Type": "application/json" }), ...fraudHeaders, "Gov-Test-Scenario": "STATEFUL",
      },
      ...(action === "trigger" && { body: JSON.stringify(payload) }),
    });
    const body = readHmrcBody(await response.text());
    if (!response.ok) {
      const forwarded = await hmrcErrorResponse(
        response.status, body, "business source summary", [nino, businessId, token],
        response.headers.get("X-CorrelationId"), markCurrentHmrcAuthorizationRequired,
      );
      if (action !== "trigger" || (response.status !== 408 && response.status < 500)) return forwarded;
      const safeBody = await forwarded.json();
      return NextResponse.json({
        ...safeBody,
        error: `The summary request outcome is unknown. Check the summary list and independent evidence before triggering again. HMRC: ${safeBody.error}`,
        outcome: "unknown",
      }, { status: forwarded.status, headers: forwarded.headers });
    }
    const valid = action === "trigger" ? isRecord(body) && isValidCalculationId(body.calculationId)
      : action === "list" ? isBsasList(body, businessId, businessType, taxYear)
        : isBsasSummary(body, calculationId as string, businessId, taxYear, nino);
    if (response.status !== 200 || !valid) {
      console.error("HMRC business source summary returned an unexpected success response", {
        status: response.status,
        correlationId: safeHmrcCorrelationId(response.headers.get("X-CorrelationId"), [nino, businessId, token]),
      });
      return NextResponse.json({
        error: action === "trigger"
          ? "HMRC returned an unexpected response. Check the summary list before triggering again."
          : "HMRC returned an unexpected business source summary.",
      }, { status: 502 });
    }
    if (action === "retrieve" && isBsasSummary(body, calculationId as string, businessId, taxYear, nino)) {
      return NextResponse.json({ ...body, summaryFingerprint: bsasSummaryFingerprint(body) }, { headers: { "Cache-Control": "private, no-store" } });
    }
    return NextResponse.json(body);
  } catch (error) {
    console.error("HMRC business source summary request could not be completed", {
      errorName: error instanceof Error ? error.name : "UnknownError",
    });
    return NextResponse.json({
      error: action === "trigger" && attempted
        ? "The summary request outcome is unknown. Check the summary list before triggering again."
        : "Unable to reach HMRC",
    }, { status: 502 });
  }
}
