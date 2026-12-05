import { HMRC_CONFIG } from '@/config/hmrc';
import { NextRequest, NextResponse } from 'next/server';
import {
  getCurrentHmrcAccessToken,
  markCurrentHmrcAuthorizationRequired,
} from '@/lib/hmrcTokens';
import { buildFraudPreventionHeaders } from '../../../utils/buildFraudPreventionHeaders';
import { isFraudClientData } from '../../../utils/hmrcFraudValidation';
import { hmrcErrorResponse, isValidBusinessId, isValidNino, isValidTaxYear, readHmrcBody, safeHmrcCorrelationId } from '../../../utils/hmrcValidation';
import { validateAnnualSubmission } from '../../../utils/annualSubmissionValidation';

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export async function POST(request: NextRequest) {
  let input: unknown;
  let requestAttempted = false;
  try {
    input = await request.json();
  } catch {
    return NextResponse.json({ error: 'Request body must be valid JSON' }, { status: 400 });
  }
  if (!isRecord(input)) {
    return NextResponse.json({ error: 'Request body must be a JSON object' }, { status: 400 });
  }

  const { action, clientData, nino, businessId, taxYear, annualSubmission } = input;
  if (action !== 'retrieve' && action !== 'submit') {
    return NextResponse.json({ error: 'Action must be retrieve or submit' }, { status: 400 });
  }
  if (!isValidNino(nino)) {
    return NextResponse.json({ error: 'A valid National Insurance number is required' }, { status: 400 });
  }
  if (!isValidBusinessId(businessId)) {
    return NextResponse.json({ error: 'A valid HMRC business ID is required' }, { status: 400 });
  }
  if (!isValidTaxYear(taxYear)) {
    return NextResponse.json({ error: 'A valid tax year is required' }, { status: 400 });
  }
  if (!isFraudClientData(clientData)) {
    return NextResponse.json({ error: 'Client fraud-prevention data is invalid' }, { status: 400 });
  }
  if (action === 'submit') {
    const error = validateAnnualSubmission(annualSubmission, taxYear);
    if (error) return NextResponse.json({ error }, { status: 400 });
  }

  try {
    const fraudHeaders = await buildFraudPreventionHeaders(clientData, request);
    const tokenResult = await getCurrentHmrcAccessToken();
    if (!tokenResult.ok) {
      return NextResponse.json({ error: tokenResult.error }, { status: tokenResult.status });
    }
    const token = tokenResult.accessToken;

    const url = `${HMRC_CONFIG.testApiUrl}/individuals/business/self-employment/${nino}/${businessId}/annual/${taxYear}`;
    requestAttempted = true;
    const response = await fetch(url, {
      method: action === 'retrieve' ? 'GET' : 'PUT',
      headers: {
        Accept: 'application/vnd.hmrc.5.0+json',
        Authorization: `Bearer ${token}`,
        ...(action === 'submit' && { 'Content-Type': 'application/json' }),
        ...fraudHeaders,
      },
      ...(action === 'submit' && { body: JSON.stringify(annualSubmission) }),
    });
    const body = readHmrcBody(await response.text());

    if (action === 'retrieve' && response.status === 404 && isRecord(body) && body.code === 'MATCHING_RESOURCE_NOT_FOUND') {
      return NextResponse.json({ submission: null });
    }
    if (!response.ok) {
      return await hmrcErrorResponse(
        response.status, body, 'annual submission', [nino, businessId, token],
        response.headers.get('X-CorrelationId'), markCurrentHmrcAuthorizationRequired,
      );
    }
    if ((action === 'retrieve' && (response.status !== 200 || !isRecord(body)))
      || (action === 'submit' && (response.status !== 204 || body !== undefined))) {
      console.error('HMRC annual submission returned an unexpected success response', {
        status: response.status,
        correlationId: safeHmrcCorrelationId(response.headers.get('X-CorrelationId'), [nino, businessId, token]),
      });
      return NextResponse.json(
        { error: action === 'submit'
          ? 'HMRC returned an unexpected response. Check whether the annual summary was received before retrying.'
          : 'HMRC returned an unexpected annual summary response.' },
        { status: 502 },
      );
    }
    return NextResponse.json(action === 'retrieve' ? { submission: body ?? null } : { success: true });
  } catch (error) {
    console.error('HMRC annual submission request could not be completed', {
      errorName: error instanceof Error ? error.name : 'UnknownError',
    });
    return NextResponse.json({
      error: action === 'submit' && requestAttempted
        ? 'The annual summary outcome is unknown. Check whether HMRC received it before retrying.'
        : 'Unable to reach HMRC',
    }, { status: 502 });
  }
}