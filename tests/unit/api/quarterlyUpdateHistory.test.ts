import { NextRequest } from 'next/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { getCurrentHmrcAccessToken } from '../../../lib/hmrcTokens';

vi.mock('../../../lib/hmrcTokens', () => ({
  getCurrentHmrcAccessToken: vi.fn(),
  markCurrentHmrcAuthorizationRequired: vi.fn(),
}));
vi.mock('@/app/api/utils/buildFraudPreventionHeaders', () => ({
  buildFraudPreventionHeaders: vi.fn().mockResolvedValue({
    'Gov-Client-Connection-Method': 'WEB_APP_VIA_SERVER',
  }),
}));

const periodId = '2024-04-06_2024-07-05';
const period = {
  periodDates: { periodStartDate: '2024-04-06', periodEndDate: '2024-07-05' },
  periodIncome: { turnover: 1200, other: 50, taxTakenOffTradingIncome: 0 },
  periodExpenses: { consolidatedExpenses: 100 },
};

function postRequest(taxYear = '2024-25') {
  return new NextRequest('http://localhost/api/hmrc/userRestrictedAuth/quarterlyUpdateHistory', {
    method: 'POST',
    body: JSON.stringify({
      clientData: {},
      nino: 'AA123456A',
      businessId: 'XAIS12345678910',
      taxYear,
    }),
    headers: { 'Content-Type': 'application/json' },
  });
}

function hmrcResponse(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

function summaryResponse() {
  return hmrcResponse({ periods: [{ periodId }] });
}

describe('quarterly update history upstream outcomes', () => {
  let post: typeof import('@/app/api/hmrc/userRestrictedAuth/quarterlyUpdateHistory/route').POST;

  beforeEach(async () => {
    vi.resetModules();
    vi.mocked(getCurrentHmrcAccessToken).mockResolvedValue({
      ok: true,
      accessToken: 'sandbox-access-token',
    });
    vi.stubGlobal('fetch', vi.fn());
    ({ POST: post } = await import('@/app/api/hmrc/userRestrictedAuth/quarterlyUpdateHistory/route'));
  });

  it('returns no updates for the documented summary no-data response', async () => {
    vi.mocked(fetch).mockResolvedValueOnce(hmrcResponse({
      code: 'MATCHING_RESOURCE_NOT_FOUND',
      message: 'Matching resource not found',
    }, 404));

    const response = await post(postRequest());

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ updates: [] });
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it('preserves an unexpected summary error status and body', async () => {
    const errorBody = { code: 'SERVICE_UNAVAILABLE', message: 'Try again later' };
    vi.mocked(fetch).mockResolvedValueOnce(hmrcResponse(errorBody, 503));

    const response = await post(postRequest());

    expect(response.status).toBe(503);
    expect(await response.json()).toEqual({
      error: errorBody.message,
      status: 503,
      details: errorBody,
    });
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it('removes sensitive details from upstream errors', async () => {
    vi.mocked(fetch).mockResolvedValueOnce(hmrcResponse({
      code: 'SERVICE_UNAVAILABLE', message: 'Failure for AA123456A', private: 'sandbox-access-token',
    }, 503));
    const response = await post(postRequest());
    expect(response.status).toBe(503);
    expect(await response.json()).toEqual({
      error: 'Failure for [redacted]', status: 503,
      details: { code: 'SERVICE_UNAVAILABLE', message: 'Failure for [redacted]' },
    });
  });

  it('retrieves historical stateful submissions without attaching simulated obligation dates', async () => {
    vi.mocked(fetch)
      .mockResolvedValueOnce(summaryResponse())
      .mockResolvedValueOnce(hmrcResponse(period));

    const response = await post(postRequest());

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({
      updates: [period],
    });
    expect(fetch).toHaveBeenCalledTimes(2);
    for (const [, options] of vi.mocked(fetch).mock.calls) {
      expect(new Headers(options?.headers).get('Gov-Test-Scenario')).toBe('STATEFUL');
    }
  });
  it('retrieves cumulative stateful data without attaching simulated obligation dates', async () => {
    vi.mocked(fetch).mockResolvedValueOnce(hmrcResponse(period));
    const response = await post(postRequest('2025-26'));
    expect(await response.json()).toEqual({ updates: [{ ...period, isCumulative: true }] });
    expect(fetch).toHaveBeenCalledOnce();
    expect(new Headers(vi.mocked(fetch).mock.calls[0][1]?.headers).get('Gov-Test-Scenario')).toBe('STATEFUL');
  });

  it('preserves period-detail errors instead of returning summary-only data', async () => {
    const errorBody = { code: 'SERVICE_UNAVAILABLE', message: 'Try again later' };
    vi.mocked(fetch)
      .mockResolvedValueOnce(summaryResponse())
      .mockResolvedValueOnce(hmrcResponse(errorBody, 503));

    const response = await post(postRequest());

    expect(response.status).toBe(503);
    expect(await response.json()).toEqual({
      error: errorBody.message,
      status: 503,
      details: errorBody,
    });
  });

  it('omits period details for the documented no-data response, not partial summary data', async () => {
    vi.mocked(fetch)
      .mockResolvedValueOnce(summaryResponse())
      .mockResolvedValueOnce(hmrcResponse({
        code: 'MATCHING_RESOURCE_NOT_FOUND',
        message: 'Matching resource not found',
      }, 404));

    const response = await post(postRequest());

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ updates: [] });
  });
});
