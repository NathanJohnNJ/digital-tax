import { NextRequest } from 'next/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { getCurrentHmrcAccessToken, markCurrentHmrcAuthorizationRequired } from '@/lib/hmrcTokens';
import { POST } from '@/app/api/hmrc/userRestrictedAuth/annualSubmission/route';

vi.mock('@/lib/hmrcTokens', () => ({
  getCurrentHmrcAccessToken: vi.fn(),
  markCurrentHmrcAuthorizationRequired: vi.fn(),
}));
vi.mock('@/app/api/utils/buildFraudPreventionHeaders', () => ({
  buildFraudPreventionHeaders: vi.fn().mockResolvedValue({}),
}));

function request(action: 'retrieve' | 'submit', overrides: Record<string, unknown> = {}) {
  return new NextRequest('http://localhost/api/annual', {
    method: 'POST',
    body: JSON.stringify({
      action, clientData: {}, nino: 'AA123456A', businessId: 'XAIS12345678910',
      taxYear: '2025-26', annualSubmission: { adjustments: { basisAdjustment: 10 } }, ...overrides,
    }),
  });
}

describe('annual submission upstream outcomes', () => {
  beforeEach(() => {
    vi.mocked(getCurrentHmrcAccessToken).mockResolvedValue({ ok: true, accessToken: 'test-secret-token' });
    vi.mocked(markCurrentHmrcAuthorizationRequired).mockResolvedValue(undefined);
    vi.stubGlobal('fetch', vi.fn());
    vi.spyOn(console, 'error').mockImplementation(() => {});
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('treats the documented matching-resource 404 as no submission', async () => {
    vi.mocked(fetch).mockResolvedValueOnce(Response.json({ code: 'MATCHING_RESOURCE_NOT_FOUND' }, { status: 404 }));
    const response = await POST(request('retrieve'));
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ submission: null });
  });

  it('forwards other 404 errors without exposing sensitive details', async () => {
    vi.mocked(fetch).mockResolvedValueOnce(Response.json({
      code: 'OTHER_ERROR', message: 'Failure for AA123456A', private: 'test-secret-token',
    }, { status: 404 }));
    const response = await POST(request('retrieve'));
    expect(response.status).toBe(404);
    expect(await response.json()).toEqual({
      error: 'Failure for [redacted]', status: 404,
      details: { code: 'OTHER_ERROR', message: 'Failure for [redacted]' },
    });
  });

  it('does not forward or log an unsafe upstream correlation header', async () => {
    vi.mocked(fetch).mockResolvedValueOnce(Response.json(
      { code: 'OTHER_ERROR', message: 'Failure' },
      { status: 400, headers: { 'X-CorrelationId': 'test-secret-token' } },
    ));
    const response = await POST(request('retrieve'));
    expect(response.status).toBe(400);
    expect(response.headers.get('X-CorrelationId')).toBeNull();
    expect(JSON.stringify(vi.mocked(console.error).mock.calls)).not.toContain('test-secret-token');
  });

  it('marks a rejected authorisation and preserves the upstream status', async () => {
    vi.mocked(fetch).mockResolvedValueOnce(Response.json({ code: 'UNAUTHORIZED', message: 'Not authorised' }, { status: 401 }));
    const response = await POST(request('submit'));
    expect(response.status).toBe(401);
    expect(markCurrentHmrcAuthorizationRequired).toHaveBeenCalledOnce();
  });

  it('rejects unexpected successful responses rather than reporting a saved summary', async () => {
    vi.mocked(fetch).mockResolvedValueOnce(Response.json({ message: 'unexpected' }, { status: 200 }));
    const response = await POST(request('submit'));
    expect(response.status).toBe(502);
    expect((await response.json()).error).toContain('before retrying');
  });

  it('accepts the documented 204 submission response', async () => {
    vi.mocked(fetch).mockResolvedValueOnce(new Response(null, { status: 204 }));
    const response = await POST(request('submit'));
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ success: true });
  });

  it('warns that a failed submission request may have been received by HMRC', async () => {
    vi.mocked(fetch).mockRejectedValueOnce(new Error('private upstream details'));
    const response = await POST(request('submit'));
    expect(response.status).toBe(502);
    expect((await response.json()).error).toContain('before retrying');
    expect(JSON.stringify(vi.mocked(console.error).mock.calls)).not.toContain('private upstream details');
  });

  it.each([
    ['2023-24', { adjustments: { overlapReliefUsed: 0, basisAdjustment: -123.45 } }],
    ['2024-25', { adjustments: { transitionProfitAmount: 0, transitionProfitAccelerationAmount: 1 } }],
    ['2025-26', { allowances: { tradingIncomeAllowance: 1000 } }],
    ['2026-27', { adjustments: { adjustmentToProfitsForClass4: 99999999999.99 } }],
    ['2026-27', { allowances: { firstYearAllowanceOnPlantAndMachinery: 20 } }],
    ['2025-26', { allowances: { structuredBuildingAllowance: [{
      amount: 0, building: { number: '1', postcode: 'SW1A 2AA' },
      firstYear: { qualifyingDate: '2024-02-29', qualifyingAmountExpenditure: 123.45 },
    }] } }],
  ])('accepts supported %s annual payloads', async (taxYear, annualSubmission) => {
    vi.mocked(fetch).mockResolvedValueOnce(new Response(null, { status: 204 }));
    const response = await POST(request('submit', { taxYear, annualSubmission }));
    expect(response.status).toBe(200);
    expect(JSON.parse(String(vi.mocked(fetch).mock.calls[0][1]?.body))).toEqual(annualSubmission);
  });

  it.each([
    ['2025-26', {}],
    ['2023-24', { adjustments: { transitionProfitAmount: 1 } }],
    ['2024-25', { adjustments: { overlapReliefUsed: 1 } }],
    ['2025-26', { adjustments: { adjustmentToProfitsForClass4: 1 } }],
    ['2024-25', { allowances: { firstYearAllowanceOnPlantAndMachinery: 1 } }],
    ['2025-26', { allowances: { electricChargePointAllowance: 1 } }],
    ['2026-27', { nonFinancials: { businessDetailsChangedRecently: false } }],
    ['2025-26', { adjustments: { transitionProfitAccelerationAmount: 0 } }],
    ['2025-26', { allowances: { tradingIncomeAllowance: 0, capitalAllowanceMainPool: 0 } }],
    ['2025-26', { allowances: { tradingIncomeAllowance: 1000.01 } }],
    ['2025-26', { adjustments: { basisAdjustment: -99999999999.991 } }],
    ['2025-26', { adjustments: { basisAdjustment: 1.001 } }],
    ['2025-26', { adjustments: { accountingAdjustment: -1 } }],
    ['2025-26', { adjustments: { extra: 'private value' } }],
    ['2025-26', { nonFinancials: { class4NicsExemptionReason: 'invalid' } }],
    ['2025-26', { allowances: { structuredBuildingAllowance: [{ amount: 1, building: { postcode: 'SW1A 2AA' } }] } }],
    ['2025-26', { allowances: { enhancedStructuredBuildingAllowance: [{
      amount: 1, building: { name: '  ', postcode: 'SW1A 2AA' },
    }] } }],
    ['2025-26', { allowances: { structuredBuildingAllowance: [{
      amount: 1, building: { name: 'A', postcode: 'SW1A 2AA' }, firstYear: { qualifyingDate: '2025-02-29', qualifyingAmountExpenditure: 1 },
    }] } }],
    ['2025-26', { allowances: { structuredBuildingAllowance: [{
      amount: 1, building: { name: 'A', postcode: 'SW1A 2AA' }, firstYear: { qualifyingDate: '2024-02-29' },
    }] } }],
  ])('rejects invalid %s annual payloads before requesting a token', async (taxYear, annualSubmission) => {
    const response = await POST(request('submit', { taxYear, annualSubmission }));
    expect(response.status).toBe(400);
    expect(JSON.stringify(await response.json())).not.toContain('private value');
    expect(getCurrentHmrcAccessToken).not.toHaveBeenCalled();
    expect(fetch).not.toHaveBeenCalled();
  });
});
