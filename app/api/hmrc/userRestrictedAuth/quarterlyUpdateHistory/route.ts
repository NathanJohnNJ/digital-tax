import { HMRC_CONFIG } from '@/config/hmrc';
import { NextRequest, NextResponse } from 'next/server';
import {
  getCurrentHmrcAccessToken,
  markCurrentHmrcAuthorizationRequired,
} from '@/lib/hmrcTokens';
import { buildFraudPreventionHeaders } from '../../../utils/buildFraudPreventionHeaders';
import { isFraudClientData } from '../../../utils/hmrcFraudValidation';
import { hmrcErrorResponse, isValidBusinessId, isValidNino, isValidTaxYear, readHmrcBody } from '../../../utils/hmrcValidation';

type HmrcPeriod = {
  periodId?: string;
  periodDates?: { periodStartDate?: string; periodEndDate?: string };
  periodIncome?: Record<string, number>;
  periodExpenses?: Record<string, number>;
  periodDisallowableExpenses?: Record<string, number>;
  receivedDate?: string;
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function messageFrom(body: unknown) {
  if (isRecord(body) && typeof body.message === 'string') return body.message;
  return 'HMRC quarterly update history request failed';
}

function codeFrom(body: unknown) {
  return isRecord(body) && typeof body.code === 'string' ? body.code : undefined;
}

function isNotFound(body: unknown) {
  return codeFrom(body) === 'MATCHING_RESOURCE_NOT_FOUND';
}

class HmrcResponseError extends Error {
  constructor(
    readonly status: number,
    readonly body: unknown,
    readonly correlationId: string | null = null,
  ) {
    super(messageFrom(body));
  }
}

export async function POST(request: NextRequest) {
  let input: unknown;
  try {
    input = await request.json();
  } catch {
    return NextResponse.json({ error: 'Request body must be valid JSON' }, { status: 400 });
  }

  if (!isRecord(input)) {
    return NextResponse.json({ error: 'Request body must be a JSON object' }, { status: 400 });
  }

  const { clientData, nino, businessId, taxYear } = input;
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

  const tokenResult = await getCurrentHmrcAccessToken();
  if (!tokenResult.ok) {
    return NextResponse.json({ error: tokenResult.error }, { status: tokenResult.status });
  }
  const token = tokenResult.accessToken;

  try {
    const fraudHeaders = await buildFraudPreventionHeaders(clientData, request);
    const apiHeaders = {
      Authorization: `Bearer ${token}`,
      ...fraudHeaders,
    };
    const isCumulative = Number(taxYear.slice(0, 4)) >= 2025;
    const summaryPath = isCumulative
      ? `/individuals/business/self-employment/${nino}/${businessId}/cumulative/${taxYear}`
      : `/individuals/business/self-employment/${nino}/${businessId}/period/${taxYear}`;
    const summaryResponse = await fetch(`${HMRC_CONFIG.testApiUrl}${summaryPath}`, {
      headers: { Accept: 'application/vnd.hmrc.5.0+json', ...apiHeaders, 'Gov-Test-Scenario': 'STATEFUL' },
    });
    const summaryBody = readHmrcBody(await summaryResponse.text());

    if (!summaryResponse.ok) {
      if (summaryResponse.status === 404 && isNotFound(summaryBody)) {
        return NextResponse.json({ updates: [] });
      }
      throw new HmrcResponseError(summaryResponse.status, summaryBody, summaryResponse.headers.get('X-CorrelationId'));
    }
    if (!isRecord(summaryBody)) {
      console.error('HMRC quarterly update history returned an invalid summary response', {
        status: summaryResponse.status,
      });
      return NextResponse.json({ error: 'HMRC returned an invalid submitted-updates response' }, { status: 502 });
    }

    if (isCumulative) {
      const period = summaryBody as HmrcPeriod;
      return NextResponse.json({
        updates: [{
          ...period,
          isCumulative: true,
        }],
      });
    }

    if (!Array.isArray(summaryBody.periods) || !summaryBody.periods.every(isRecord)) {
      console.error('HMRC period summary list returned an invalid response');
      return NextResponse.json({ error: 'HMRC returned an invalid submitted-updates response' }, { status: 502 });
    }
    const periodList = summaryBody.periods as HmrcPeriod[];
    const details = await Promise.all(periodList.map(async (period) => {
      if (period.periodDates && period.periodIncome && period.periodExpenses) return period;
      if (!period.periodId) {
        throw new HmrcResponseError(502, { message: 'HMRC period summary did not include a period ID' });
      }

      const detailResponse = await fetch(
        `${HMRC_CONFIG.testApiUrl}/individuals/business/self-employment/${nino}/${businessId}/period/${taxYear}/${encodeURIComponent(period.periodId)}`,
        { headers: { Accept: 'application/vnd.hmrc.5.0+json', ...apiHeaders, 'Gov-Test-Scenario': 'STATEFUL' } },
      );
      const detailBody = readHmrcBody(await detailResponse.text());
      if (!detailResponse.ok) {
        if (detailResponse.status === 404 && isNotFound(detailBody)) return null;
        throw new HmrcResponseError(detailResponse.status, detailBody, detailResponse.headers.get('X-CorrelationId'));
      }
      if (!isRecord(detailBody)) {
        throw new HmrcResponseError(502, { message: 'HMRC returned an invalid period summary response' });
      }
      return detailBody as HmrcPeriod;
    }));

    const updates = details
      .filter((period): period is HmrcPeriod => period !== null)
      .sort((left, right) => String(left.periodDates?.periodStartDate).localeCompare(String(right.periodDates?.periodStartDate)));

    return NextResponse.json({ updates });
  } catch (error) {
    if (error instanceof HmrcResponseError) {
      return await hmrcErrorResponse(
        error.status, error.body, 'quarterly update history request', [nino, businessId, token],
        error.correlationId, markCurrentHmrcAuthorizationRequired,
      );
    }
    console.error('HMRC quarterly update history request could not be completed', {
      errorName: error instanceof Error ? error.name : 'UnknownError',
    });
    return NextResponse.json({ error: 'Unable to retrieve submitted updates from HMRC' }, { status: 502 });
  }
}