import { createHash } from "node:crypto";
import { NextRequest, NextResponse } from "next/server";
import { HMRC_CONFIG } from "@/config/hmrc";
import { pool } from "@/lib/db";
import { isUuid } from "@/lib/digitalRecords";
import { getRecordUser, logRecordRouteError } from "@/lib/digitalRecordsServer";
import { getCurrentHmrcAccessToken, markCurrentHmrcAuthorizationRequired } from "@/lib/hmrcTokens";
import { buildFraudPreventionHeaders } from "@/app/api/utils/buildFraudPreventionHeaders";
import { isFraudClientData } from "@/app/api/utils/hmrcFraudValidation";
import { validateLossesSubmission } from "@/app/api/utils/lossesValidation";
import {
  hmrcErrorResponse, isRecord, isValidBusinessId, isValidNino, isValidTaxYear,
  readHmrcBody, readJsonRecord, safeHmrcCorrelationId,
} from "@/app/api/utils/hmrcValidation";

function canonical(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonical);
  if (isRecord(value)) return Object.fromEntries(Object.entries(value).sort(([a], [b]) => a.localeCompare(b)).map(([key, item]) => [key, canonical(item)]));
  return value;
}

function lossesUrl(nino: string, businessId: string, taxYear: string): string {
  return `${HMRC_CONFIG.testApiUrl}/individuals/losses/${nino}/businesses/${businessId}/loss-claims/${taxYear}`;
}

function taxYearEnded(taxYear: string): boolean {
  const endYear = Number(taxYear.slice(0, 4)) + 1;
  const endDate = new Date(`${endYear}-04-05T23:59:59.999Z`);
  return Number.isFinite(endDate.getTime()) && endDate.getTime() < Date.now();
}

export async function GET(request: NextRequest) {
  const auth = await getRecordUser();
  if (!auth.ok) return auth.response;
  const nino = request.nextUrl.searchParams.get("nino");
  const businessId = request.nextUrl.searchParams.get("businessId");
  const taxYear = request.nextUrl.searchParams.get("taxYear");
  const history = request.nextUrl.searchParams.get("history") === "true";
  if (!isValidNino(nino) || !isValidBusinessId(businessId) || !isValidTaxYear(taxYear)) {
    return NextResponse.json({ error: "Invalid losses request" }, { status: 400 });
  }
  try {
    const business = await pool.query(
      `SELECT id::text AS id FROM public.record_businesses
       WHERE user_id = $1 AND hmrc_business_id = $2 AND is_active = true`,
      [auth.userId, businessId],
    );
    if (business.rows.length !== 1) return NextResponse.json({ error: "Active business not found for this account" }, { status: 404 });
  } catch (error) {
    await logRecordRouteError("losses business lookup", error);
    return NextResponse.json({ error: "Unable to verify this business" }, { status: 500 });
  }
  if (history) {
    try {
      const result = await pool.query(
        `SELECT s.id::text AS "submissionId", s.operation, s.payload, s.outcome,
                s.hmrc_status AS "hmrcStatus", s.hmrc_correlation_id AS "correlationId",
                s.created_at AS "createdAt", s.updated_at AS "updatedAt", s.hmrc_response AS "hmrcResponse"
         FROM public.record_losses_submissions s
         JOIN public.record_businesses b ON b.id = s.record_business_id AND b.user_id = s.user_id
         WHERE s.user_id = $1 AND b.hmrc_business_id = $2 AND s.tax_year = $3
         ORDER BY s.created_at DESC, s.id DESC LIMIT 100`,
        [auth.userId, businessId, taxYear],
      );
      return NextResponse.json({ submissions: result.rows }, { headers: { "Cache-Control": "private, no-store" } });
    } catch (error) {
      await logRecordRouteError("losses history", error);
      return NextResponse.json({ error: "Unable to load losses history" }, { status: 500 });
    }
  }
  // Browser retrieval uses POST because fraud data is derived by the server and history uses GET.
  return NextResponse.json({ error: "Use POST or PUT retrieve actions with validated client data" }, { status: 405 });
}

export async function POST(request: NextRequest) {
  const auth = await getRecordUser();
  if (!auth.ok) return auth.response;
  const parsed = await readJsonRecord(request);
  if (!parsed.ok) return NextResponse.json({ error: parsed.error }, { status: 400 });
  const { action, nino, businessId, taxYear, clientData } = parsed.value;
  if (action !== "retrieve" || !isValidNino(nino) || !isValidBusinessId(businessId)
    || !isValidTaxYear(taxYear) || !isFraudClientData(clientData)
    || Object.keys(parsed.value).some((key) => !["action", "nino", "businessId", "taxYear", "clientData"].includes(key))) {
    return NextResponse.json({ error: "Invalid losses retrieve request" }, { status: 400 });
  }
  try {
    const business = await pool.query(
      `SELECT id::text AS id FROM public.record_businesses
       WHERE user_id = $1 AND hmrc_business_id = $2 AND is_active = true`,
      [auth.userId, businessId],
    );
    if (business.rows.length !== 1) return NextResponse.json({ error: "Active business not found for this account" }, { status: 404 });
  } catch (error) {
    await logRecordRouteError("losses retrieve business lookup", error);
    return NextResponse.json({ error: "Unable to verify this business" }, { status: 500 });
  }
  try {
    const fraudHeaders = await buildFraudPreventionHeaders(clientData, request);
    const tokenResult = await getCurrentHmrcAccessToken();
    if (!tokenResult.ok) return NextResponse.json({ error: tokenResult.error }, { status: tokenResult.status });
    const response = await fetch(lossesUrl(nino, businessId, taxYear), {
      method: "GET",
      headers: {
        Accept: "application/vnd.hmrc.7.0+json",
        Authorization: `Bearer ${tokenResult.accessToken}`,
        ...fraudHeaders,
        "Gov-Test-Scenario": "STATEFUL",
      },
    });
    const body = readHmrcBody(await response.text());
    if (!response.ok) {
      if (response.status === 404 && isRecord(body) && body.code === "MATCHING_RESOURCE_NOT_FOUND") {
        return NextResponse.json({ losses: null }, { status: 200 });
      }
      return hmrcErrorResponse(response.status, body, "losses retrieve", [nino, businessId, tokenResult.accessToken],
        response.headers.get("X-CorrelationId"), markCurrentHmrcAuthorizationRequired);
    }
    if (response.status !== 200 || !isRecord(body) || typeof body.submittedOn !== "string"
      || (body.claims !== undefined && !isRecord(body.claims))
      || (body.losses !== undefined && !isRecord(body.losses))) {
      console.error("HMRC losses retrieve returned an unexpected success response", {
        status: response.status,
        correlationId: safeHmrcCorrelationId(response.headers.get("X-CorrelationId"), [nino, businessId, tokenResult.accessToken]),
      });
      return NextResponse.json({ error: "HMRC returned an unexpected losses response" }, { status: 502 });
    }
    return NextResponse.json({ losses: body }, { headers: { "Cache-Control": "private, no-store" } });
  } catch (error) {
    console.error("HMRC losses retrieve could not be completed", { errorName: error instanceof Error ? error.name : "UnknownError" });
    return NextResponse.json({ error: "Unable to reach HMRC" }, { status: 502 });
  }
}

export async function PUT(request: NextRequest) {
  const auth = await getRecordUser();
  if (!auth.ok) return auth.response;
  const parsed = await readJsonRecord(request);
  if (!parsed.ok) return NextResponse.json({ error: parsed.error }, { status: 400 });
  const { submissionId, nino, businessId, taxYear, losses, confirm, clientData } = parsed.value;
  if (!isUuid(submissionId) || !isValidNino(nino) || !isValidBusinessId(businessId) || !isValidTaxYear(taxYear)
    || confirm !== true || !isFraudClientData(clientData)
    || Object.keys(parsed.value).some((key) => !["submissionId", "nino", "businessId", "taxYear", "losses", "confirm", "clientData"].includes(key))) {
    return NextResponse.json({ error: "Invalid losses submission request" }, { status: 400 });
  }
  if (!taxYearEnded(taxYear)) {
    return NextResponse.json({ error: "Losses and claims can only be submitted after the selected tax year has ended" }, { status: 400 });
  }
  const validationError = validateLossesSubmission(losses);
  if (validationError) return NextResponse.json({ error: validationError }, { status: 400 });
  const payload = canonical(losses);
  const requestKey = createHash("sha256").update(JSON.stringify([nino, businessId, taxYear, payload])).digest("hex");
  try {
    const previous = await pool.query(
      `SELECT outcome, request_key AS "requestKey" FROM public.record_losses_submissions WHERE id = $1 AND user_id = $2`,
      [submissionId, auth.userId],
    );
    if (previous.rows[0]) {
      if (previous.rows[0].outcome === "succeeded" && previous.rows[0].requestKey === requestKey) {
        return NextResponse.json({ success: true, submissionId, previouslySubmitted: true });
      }
      return NextResponse.json({ error: "This losses reference has already been used. Check its history.", submissionId }, { status: 409 });
    }
    const business = await pool.query(
      `SELECT id::text AS id FROM public.record_businesses
       WHERE user_id = $1 AND hmrc_business_id = $2 AND is_active = true`,
      [auth.userId, businessId],
    );
    if (business.rows.length !== 1) return NextResponse.json({ error: "Active business not found for this account" }, { status: 404 });
    const recordBusinessId = business.rows[0].id;
    await pool.query(
      `INSERT INTO public.record_losses_submissions
       (id, user_id, record_business_id, tax_year, operation, payload, request_key)
       VALUES ($1,$2,$3,$4,'put',$5,$6)`,
      [submissionId, auth.userId, recordBusinessId, taxYear, payload, requestKey],
    );
  } catch (error) {
    await logRecordRouteError("losses submission preparation", error);
    return NextResponse.json({ error: "Unable to prepare losses submission" }, { status: 500 });
  }
  try {
    const fraudHeaders = await buildFraudPreventionHeaders(clientData, request);
    const tokenResult = await getCurrentHmrcAccessToken();
    if (!tokenResult.ok) return NextResponse.json({ error: tokenResult.error }, { status: tokenResult.status });
    const token = tokenResult.accessToken;
    const response = await fetch(lossesUrl(nino, businessId, taxYear), {
      method: "PUT",
      headers: {
        Accept: "application/vnd.hmrc.7.0+json",
        "Content-Type": "application/json",
        Authorization: `Bearer ${token}`,
        ...fraudHeaders,
        "Gov-Test-Scenario": "STATEFUL",
      },
      body: JSON.stringify(payload),
    });
    const body = readHmrcBody(await response.text());
    const correlationId = safeHmrcCorrelationId(response.headers.get("X-CorrelationId"), [nino, businessId, token]);
    if (!response.ok) {
      const forwarded = await hmrcErrorResponse(response.status, body, "losses submit", [nino, businessId, token],
        response.headers.get("X-CorrelationId"), markCurrentHmrcAuthorizationRequired);
      await pool.query(
        `UPDATE public.record_losses_submissions SET outcome=$3, hmrc_status=$4, hmrc_correlation_id=$5,
         hmrc_response=jsonb_build_object('forwarded', $6::boolean), updated_at=now()
         WHERE id=$1 AND user_id=$2`,
        [submissionId, auth.userId, response.status === 408 || response.status >= 500 ? "unknown" : "failed",
          response.status, correlationId, true],
      ).catch(() => undefined);
      if (response.status === 408 || response.status >= 500) {
        const safeBody = await forwarded.json();
        return NextResponse.json({
          ...safeBody,
          outcome: "unknown",
          error: `The losses submission outcome is unknown. Check HMRC retrieve and independent evidence before retrying. HMRC: ${safeBody.error}`,
          submissionId,
        }, { status: forwarded.status, headers: forwarded.headers });
      }
      return forwarded;
    }
    if (response.status !== 204) {
      await pool.query(
        `UPDATE public.record_losses_submissions SET outcome='unknown', hmrc_status=$3, hmrc_correlation_id=$4, updated_at=now()
         WHERE id=$1 AND user_id=$2`,
        [submissionId, auth.userId, response.status, correlationId],
      ).catch(() => undefined);
      return NextResponse.json({ error: "HMRC returned an unexpected response. Retrieve the losses to check the outcome.", outcome: "unknown", submissionId }, { status: 502 });
    }
    await pool.query(
      `UPDATE public.record_losses_submissions SET outcome='succeeded', hmrc_status=204, hmrc_correlation_id=$3,
       hmrc_response=jsonb_build_object('submittedOnChecked', now()), updated_at=now()
       WHERE id=$1 AND user_id=$2`,
      [submissionId, auth.userId, correlationId],
    ).catch(() => undefined);
    return NextResponse.json({ success: true, submissionId, previouslySubmitted: false });
  } catch (error) {
    await pool.query(
      `UPDATE public.record_losses_submissions SET outcome='unknown', hmrc_response=jsonb_build_object('transport', 'interrupted'), updated_at=now()
       WHERE id=$1 AND user_id=$2`,
      [submissionId, auth.userId],
    ).catch(() => undefined);
    console.error("HMRC losses submission could not be completed", { errorName: error instanceof Error ? error.name : "UnknownError" });
    return NextResponse.json({ error: "The losses submission outcome is unknown. Retrieve the losses to check it.", outcome: "unknown", submissionId }, { status: 502 });
  }
}

export async function DELETE(request: NextRequest) {
  const auth = await getRecordUser();
  if (!auth.ok) return auth.response;
  const parsed = await readJsonRecord(request);
  if (!parsed.ok) return NextResponse.json({ error: parsed.error }, { status: 400 });
  const { submissionId, nino, businessId, taxYear, confirm, clientData } = parsed.value;
  if (!isUuid(submissionId) || !isValidNino(nino) || !isValidBusinessId(businessId) || !isValidTaxYear(taxYear)
    || confirm !== true || !isFraudClientData(clientData)
    || Object.keys(parsed.value).some((key) => !["submissionId", "nino", "businessId", "taxYear", "confirm", "clientData"].includes(key))) {
    return NextResponse.json({ error: "Invalid losses removal request" }, { status: 400 });
  }
  const requestKey = createHash("sha256").update(JSON.stringify([nino, businessId, taxYear, "delete"])).digest("hex");
  try {
    const previous = await pool.query(`SELECT outcome, request_key AS "requestKey" FROM public.record_losses_submissions WHERE id=$1 AND user_id=$2`, [submissionId, auth.userId]);
    if (previous.rows[0]) {
      if (previous.rows[0].outcome === "succeeded" && previous.rows[0].requestKey === requestKey) return NextResponse.json({ success: true, submissionId, previouslySubmitted: true });
      return NextResponse.json({ error: "This removal reference has already been used. Check its history.", submissionId }, { status: 409 });
    }
    const business = await pool.query(`SELECT id::text AS id FROM public.record_businesses WHERE user_id=$1 AND hmrc_business_id=$2 AND is_active=true`, [auth.userId, businessId]);
    if (business.rows.length !== 1) return NextResponse.json({ error: "Active business not found for this account" }, { status: 404 });
    await pool.query(
      `INSERT INTO public.record_losses_submissions (id,user_id,record_business_id,tax_year,operation,payload,request_key)
       VALUES ($1,$2,$3,$4,'delete','{}',$5)`,
      [submissionId, auth.userId, business.rows[0].id, taxYear, requestKey],
    );
  } catch (error) {
    await logRecordRouteError("losses removal preparation", error);
    return NextResponse.json({ error: "Unable to prepare losses removal" }, { status: 500 });
  }
  try {
    const fraudHeaders = await buildFraudPreventionHeaders(clientData, request);
    const tokenResult = await getCurrentHmrcAccessToken();
    if (!tokenResult.ok) return NextResponse.json({ error: tokenResult.error }, { status: tokenResult.status });
    const token = tokenResult.accessToken;
    const response = await fetch(lossesUrl(nino, businessId, taxYear), {
      method: "DELETE",
      headers: { Accept: "application/vnd.hmrc.7.0+json", Authorization: `Bearer ${token}`, ...fraudHeaders, "Gov-Test-Scenario": "STATEFUL" },
    });
    const body = readHmrcBody(await response.text());
    const correlationId = safeHmrcCorrelationId(response.headers.get("X-CorrelationId"), [nino, businessId, token]);
    if (!response.ok) {
      const forwarded = await hmrcErrorResponse(response.status, body, "losses remove", [nino, businessId, token],
        response.headers.get("X-CorrelationId"), markCurrentHmrcAuthorizationRequired);
      await pool.query(
        `UPDATE public.record_losses_submissions SET outcome=$3,hmrc_status=$4,hmrc_correlation_id=$5,updated_at=now()
         WHERE id=$1 AND user_id=$2`,
        [submissionId, auth.userId, response.status === 408 || response.status >= 500 ? "unknown" : "failed", response.status, correlationId],
      ).catch(() => undefined);
      if (response.status === 408 || response.status >= 500) {
        const safeBody = await forwarded.json();
        return NextResponse.json({ ...safeBody, outcome: "unknown", error: `The removal outcome is unknown. Retrieve the losses to check it. HMRC: ${safeBody.error}`, submissionId }, { status: forwarded.status, headers: forwarded.headers });
      }
      return forwarded;
    }
    if (response.status !== 204) {
      await pool.query(`UPDATE public.record_losses_submissions SET outcome='unknown',hmrc_status=$3,hmrc_correlation_id=$4,updated_at=now() WHERE id=$1 AND user_id=$2`,
        [submissionId, auth.userId, response.status, correlationId]).catch(() => undefined);
      return NextResponse.json({ error: "HMRC returned an unexpected response. Retrieve the losses to check the removal.", outcome: "unknown", submissionId }, { status: 502 });
    }
    await pool.query(`UPDATE public.record_losses_submissions SET outcome='succeeded',hmrc_status=204,hmrc_correlation_id=$3,updated_at=now() WHERE id=$1 AND user_id=$2`,
      [submissionId, auth.userId, correlationId]).catch(() => undefined);
    return NextResponse.json({ success: true, submissionId, previouslySubmitted: false });
  } catch (error) {
    await pool.query(`UPDATE public.record_losses_submissions SET outcome='unknown',hmrc_response=jsonb_build_object('transport','interrupted'),updated_at=now() WHERE id=$1 AND user_id=$2`,
      [submissionId, auth.userId]).catch(() => undefined);
    return NextResponse.json({ error: "The removal outcome is unknown. Retrieve the losses to check it.", outcome: "unknown", submissionId }, { status: 502 });
  }
}
