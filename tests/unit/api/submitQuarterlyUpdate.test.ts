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

function postRequest(body: unknown) {
  return new NextRequest('http://localhost/api/hmrc/userRestrictedAuth/submitQuarterlyUpdate', {
    method: 'POST',
    body: JSON.stringify(body),
    headers: { 'Content-Type': 'application/json' },
  });
}

function submission(taxYear: string, periodIncome: Record<string, number>) {
  return {
    clientData: {},
    nino: 'AA123456A',
    businessId: 'XAIS12345678910',
    taxYear,
    periodStartDate: `${taxYear.slice(0, 4)}-04-06`,
    periodEndDate: `${Number(taxYear.slice(0, 4)) + 1}-04-05`,
    periodIncome,
    periodExpenses: { consolidatedExpenses: 0 },
  };
}

describe('quarterly update income schema by tax year', () => {
  let post: typeof import('@/app/api/hmrc/userRestrictedAuth/submitQuarterlyUpdate/route').POST;

  beforeEach(async () => {
    vi.resetModules();
    vi.mocked(getCurrentHmrcAccessToken).mockResolvedValue({
      ok: true,
      accessToken: 'sandbox-access-token',
    });
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(
      new Response(JSON.stringify({ periodId: '2022-04-06_2023-04-05' }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      }),
    ));
    ({ POST: post } = await import('@/app/api/hmrc/userRestrictedAuth/submitQuarterlyUpdate/route'));
  });

  it('accepts and submits only turnover and other for tax year 2022-23', async () => {
    const response = await post(postRequest(submission('2022-23', {
      turnover: 1200,
      other: 50,
    })));

    expect(response.status).toBe(200);
    const [, init] = vi.mocked(fetch).mock.calls[0];
    expect(JSON.parse(String(init?.body)).periodIncome).toEqual({
      turnover: 1200,
      other: 50,
    });
  });

  it('requires and submits taxTakenOffTradingIncome from tax year 2023-24', async () => {
    const response = await post(postRequest(submission('2023-24', {
      turnover: 1200,
      other: 50,
      taxTakenOffTradingIncome: 25,
    })));

    expect(response.status).toBe(200);
    const [, init] = vi.mocked(fetch).mock.calls[0];
    expect(JSON.parse(String(init?.body)).periodIncome).toEqual({
      turnover: 1200,
      other: 50,
      taxTakenOffTradingIncome: 25,
    });
  });

  it('rejects a missing taxTakenOffTradingIncome value from tax year 2023-24', async () => {
    const response = await post(postRequest(submission('2023-24', {
      turnover: 1200,
      other: 50,
    })));

    expect(response.status).toBe(400);
    expect(fetch).not.toHaveBeenCalled();
  });

  it('rejects the unsupported tax field for tax year 2022-23 before calling HMRC', async () => {
    const response = await post(postRequest(submission('2022-23', {
      turnover: 1200,
      other: 50,
      taxTakenOffTradingIncome: 25,
    })));

    expect(response.status).toBe(400);
    expect(fetch).not.toHaveBeenCalled();
  });

  it('rejects amounts above the HMRC maximum before calling HMRC', async () => {
    const response = await post(postRequest(submission('2025-26', {
      turnover: 100000000000, other: 0, taxTakenOffTradingIncome: 0,
    })));
    expect(response.status).toBe(400);
    expect(fetch).not.toHaveBeenCalled();
  });

  it('accepts the documented empty 204 cumulative submission response', async () => {
    vi.mocked(fetch).mockResolvedValueOnce(new Response(null, { status: 204 }));
    const response = await post(postRequest(submission('2025-26', {
      turnover: 1200, other: 50, taxTakenOffTradingIncome: 0,
    })));
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ success: true });
  });

  it('does not report success for an unexpected cumulative response', async () => {
    const response = await post(postRequest(submission('2025-26', {
      turnover: 1200, other: 50, taxTakenOffTradingIncome: 0,
    })));
    expect(response.status).toBe(502);
    expect((await response.json()).error).toContain('before retrying');
  });

  it('preserves upstream errors without returning or logging sensitive details', async () => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => {});
    vi.mocked(fetch).mockResolvedValueOnce(Response.json({
      code: 'INVALID_REQUEST', message: 'Invalid AA123456A', private: 'sandbox-access-token',
    }, { status: 400 }));
    const response = await post(postRequest(submission('2025-26', {
      turnover: 1200, other: 50, taxTakenOffTradingIncome: 0,
    })));
    expect(response.status).toBe(400);
    expect(await response.json()).toEqual({
      error: 'Invalid [redacted]', status: 400,
      details: { code: 'INVALID_REQUEST', message: 'Invalid [redacted]' },
    });
    expect(JSON.stringify(log.mock.calls)).not.toContain('sandbox-access-token');
    log.mockRestore();
  });

  it('warns that a failed submission request may have been received by HMRC', async () => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => {});
    vi.mocked(fetch).mockRejectedValueOnce(new Error('private upstream details'));
    const response = await post(postRequest(submission('2025-26', {
      turnover: 1200, other: 50, taxTakenOffTradingIncome: 0,
    })));
    expect(response.status).toBe(502);
    expect((await response.json()).error).toContain('before retrying');
    expect(JSON.stringify(log.mock.calls)).not.toContain('private upstream details');
    log.mockRestore();
  });
});
