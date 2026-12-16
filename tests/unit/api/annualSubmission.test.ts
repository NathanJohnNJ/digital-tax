import { NextRequest } from 'next/server';
import { createHash } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { getCurrentHmrcAccessToken, markCurrentHmrcAuthorizationRequired } from '@/lib/hmrcTokens';
import { GET, PATCH, POST } from '@/app/api/hmrc/userRestrictedAuth/annualSubmission/route';

const db = vi.hoisted(() => {
  const query = vi.fn();
  const release = vi.fn();
  return { query, release, connect: vi.fn(async () => ({ query, release, on: vi.fn(), removeListener: vi.fn() })) };
});
vi.mock('@/lib/db', () => ({ pool: { query: db.query, connect: db.connect } }));
vi.mock('@/lib/digitalRecordsServer', () => ({
  getRecordUser: vi.fn().mockResolvedValue({ ok: true, userId: '123' }),
  logRecordRouteError: vi.fn(),
}));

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
      taxYear: '2025-26', ...(action === 'submit' && {
        annualSubmission: { adjustments: { basisAdjustment: 10 } },
        submissionId: '22222222-2222-4222-8222-222222222222', confirm: true,
      }), ...overrides,
    }),
  });
}

describe('annual submission upstream outcomes', () => {
  beforeEach(() => {
    vi.mocked(getCurrentHmrcAccessToken).mockResolvedValue({ ok: true, accessToken: 'test-secret-token' });
    vi.mocked(markCurrentHmrcAuthorizationRequired).mockResolvedValue(undefined);
    db.query.mockReset().mockImplementation(async (sql: string) => {
      if (sql.includes('FROM public.record_businesses')) return { rows: [{ id: 'owned' }] };
      if (sql.includes('pg_try_advisory_xact_lock')) return { rows: [{ acquired: true }] };
      if (sql.includes('INSERT INTO public.record_annual_submissions')) return { rows: [{ id: '22222222-2222-4222-8222-222222222222' }] };
      return { rows: [] };
    });
    db.release.mockClear();
    vi.stubGlobal('fetch', vi.fn());
    vi.spyOn(console, 'error').mockImplementation(() => {});
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('reconciles a saved and HMRC cumulative quarterly summary for annual review', async () => {
    db.query.mockImplementation(async (sql: string) => {
      if (sql.includes('string_agg(r.id::text')) return { rows: [{
        recordBusinessId: 'owned', recordType: 'income', category: 'turnover', recordCount: '2',
        amountGbp: '120.00', recordVersions: '1,2', records: [],
      }] };
      if (sql.includes('FROM public.record_businesses')) return { rows: [{ id: 'owned' }] };
      if (sql.includes('FROM public.record_submission_snapshots s')) return { rows: [{
        submissionId: '11111111-1111-4111-8111-111111111111',
        fromDate: '2025-04-06', toDate: '2026-04-05', outcome: 'succeeded',
        reconciliation: null,
        payload: { periodDates: { periodStartDate: '2025-04-06', periodEndDate: '2026-04-05' }, periodIncome: { turnover: 100 } },
      }] };
      return { rows: [] };
    });
    vi.mocked(fetch).mockResolvedValueOnce(Response.json({
      periodDates: { periodStartDate: '2025-04-06', periodEndDate: '2026-04-05' },
      periodIncome: { turnover: 100 },
    }));
    const response = await POST(request('retrieve', { action: 'reconcile' }));
    expect(response.status).toBe(200);
    const body = await response.json();
    expect(body.reconciliation.available).toBe(true);
    expect(body.reconciliation.savedPayload).toMatchObject({ periodIncome: { turnover: 120, other: 0 } });
    expect(body.reconciliation.savedVsHmrcDeltas).toContainEqual({
      path: 'periodIncome.turnover', left: 120, right: 100, delta: -20,
    });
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

  it.each([302, 304])('keeps a terminal %s uncertain without forwarding a redirect', async (status) => {
    vi.mocked(fetch).mockResolvedValueOnce(new Response(null, { status }));
    const response = await POST(request('submit'));
    expect(response.status).toBe(502);
    expect(response.headers.get('location')).toBeNull();
    expect(db.query.mock.calls.find(([sql]) => sql.includes('SET outcome = $1'))?.[1].slice(0, 2)).toEqual(['unknown', status]);
    expect(fetch).toHaveBeenCalledOnce();
  });

  it.each([408, 503])('preserves %s and records an unknown annual outcome', async (status) => {
    vi.mocked(fetch).mockResolvedValueOnce(Response.json({ code: 'SERVER_ERROR', message: 'Unavailable' }, { status }));
    const response = await POST(request('submit'));
    expect(response.status).toBe(status);
    expect(await response.json()).toMatchObject({ outcome: 'unknown' });
    expect(db.query.mock.calls.find(([sql]) => sql.includes('SET outcome = $1'))?.[1].slice(0, 2)).toEqual(['unknown', status]);
  });

  it('accepts the documented 204 submission response', async () => {
    vi.mocked(fetch).mockResolvedValueOnce(new Response(null, { status: 204 }));
    const response = await POST(request('submit'));
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ success: true, submissionId: '22222222-2222-4222-8222-222222222222' });
    expect(db.query.mock.calls.findIndex(([sql]) => sql.includes('INSERT INTO public.record_annual_submissions')))
      .toBeLessThan(db.query.mock.calls.findIndex(([sql]) => sql.includes('SET outcome = $1')));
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

  it('blocks an unresolved write before calling HMRC', async () => {
    db.query.mockImplementation(async (sql: string) => {
      if (sql.includes('FROM public.record_businesses')) return { rows: [{ id: 'owned' }] };
      if (sql.includes('pg_try_advisory_xact_lock')) return { rows: [{ acquired: true }] };
      if (sql.includes('UNION ALL')) return { rows: [{ id: 'pending' }] };
      return { rows: [] };
    });
    expect((await POST(request('submit'))).status).toBe(409);
    expect(fetch).not.toHaveBeenCalled();
  });

  it('rejects unconfirmed submissions and businesses not owned by the user', async () => {
    expect((await POST(request('submit', { confirm: false }))).status).toBe(400);
    expect(db.query).not.toHaveBeenCalled();
    db.query.mockResolvedValueOnce({ rows: [] });
    expect((await POST(request('submit'))).status).toBe(404);
    expect(fetch).not.toHaveBeenCalled();
  });

  it('does not send if the shared business/year lock is busy', async () => {
    db.query.mockImplementation(async (sql: string) => {
      if (sql.includes('FROM public.record_businesses')) return { rows: [{ id: 'owned' }] };
      if (sql.includes('pg_try_advisory_xact_lock')) return { rows: [{ acquired: false }] };
      return { rows: [] };
    });
    expect((await POST(request('submit'))).status).toBe(409);
    expect(fetch).not.toHaveBeenCalled();
    expect(db.query.mock.calls.some(([sql]) => sql.includes('INSERT INTO public.record_annual_submissions'))).toBe(false);
  });

  it('does not resend an already successful identical attempt', async () => {
    const requestKey = createHash('sha256').update(JSON.stringify([
      'AA123456A', 'XAIS12345678910', '2025-26', { adjustments: { basisAdjustment: 10 } },
    ])).digest('hex');
    db.query.mockImplementation(async (sql: string) => {
      if (sql.includes('FROM public.record_businesses')) return { rows: [{ id: 'owned' }] };
      if (sql.includes('pg_try_advisory_xact_lock')) return { rows: [{ acquired: true }] };
      if (sql.includes('request_key AS')) return { rows: [{ outcome: 'succeeded', requestKey }] };
      return { rows: [] };
    });
    const response = await POST(request('submit'));
    expect(await response.json()).toMatchObject({ success: true, previouslySubmitted: true });
    expect(fetch).not.toHaveBeenCalled();
  });

  it('rejects reused IDs for a different request and marks 5xx outcomes unknown', async () => {
    db.query.mockImplementationOnce(async () => ({ rows: [{ id: 'owned' }] }))
      .mockImplementationOnce(async () => ({ rows: [] }))
      .mockImplementationOnce(async () => ({ rows: [{ acquired: true }] }))
      .mockImplementationOnce(async () => ({ rows: [{ outcome: 'succeeded', requestKey: 'different' }] }));
    expect((await POST(request('submit'))).status).toBe(409);
    expect(fetch).not.toHaveBeenCalled();
    db.query.mockReset().mockImplementation(async (sql: string) => {
      if (sql.includes('FROM public.record_businesses')) return { rows: [{ id: 'owned' }] };
      if (sql.includes('pg_try_advisory_xact_lock')) return { rows: [{ acquired: true }] };
      if (sql.includes('INSERT INTO public.record_annual_submissions')) return { rows: [{ id: 'x' }] };
      return { rows: [] };
    });
    vi.mocked(fetch).mockResolvedValueOnce(Response.json({ code: 'SERVER_ERROR', message: 'Failure' }, { status: 503 }));
    expect((await POST(request('submit'))).status).toBe(503);
    expect(db.query.mock.calls.find(([sql]) => sql.includes('SET outcome = $1'))?.[1][0]).toBe('unknown');
  });

  it('scopes history to the signed-in user and records a confirmed reconciliation under the lock', async () => {
    expect((await GET(new NextRequest('http://localhost/api/annual?businessId=XAIS12345678910&taxYear=2025-26'))).status).toBe(200);
    expect(db.query.mock.calls[0][1]).toEqual(['123', 'XAIS12345678910', '2025-26']);
    db.query.mockReset().mockImplementation(async (sql: string) => {
      if (sql.includes('SELECT b.hmrc_business_id')) return { rows: [{ businessId: 'XAIS12345678910', taxYear: '2025-26' }] };
      if (sql.includes('pg_try_advisory_xact_lock')) return { rows: [{ acquired: true }] };
      if (sql.includes('UPDATE public.record_annual_submissions')) return { rows: [{ id: 'x' }] };
      return { rows: [] };
    });
    const response = await PATCH(new NextRequest('http://localhost/api/annual', { method: 'PATCH', body: JSON.stringify({
      submissionId: '22222222-2222-4222-8222-222222222222', decision: 'not-received', note: 'Checked HMRC', confirm: true,
    }) }));
    expect(response.status).toBe(200);
    expect(db.query.mock.calls.some(([sql]) => sql === 'COMMIT')).toBe(true);
  });

  it('does not reconcile an attempt not owned by the signed-in user', async () => {
    const response = await PATCH(new NextRequest('http://localhost/api/annual', { method: 'PATCH', body: JSON.stringify({
      submissionId: '22222222-2222-4222-8222-222222222222', decision: 'received', note: 'Checked', confirm: true,
    }) }));
    expect(response.status).toBe(404);
    expect(db.query.mock.calls.some(([sql]) => sql.includes('UPDATE public.record_annual_submissions'))).toBe(false);
  });

  it.each([
    ['uk-property', 'uk', { ukProperty: { adjustments: { nonResidentLandlord: false } } }],
    ['foreign-property', 'foreign', { foreignProperty: [{ countryCode: 'FRA', adjustments: { balancingCharge: 10 } }] }],
  ])('uses the property v6 %s route and accepts its documented empty 200', async (businessType, path, annualSubmission) => {
    vi.mocked(fetch).mockResolvedValueOnce(new Response(null, { status: 200 }));
    const response = await POST(request('submit', { businessType, annualSubmission }));
    expect(response.status).toBe(200);
    const [url, options] = vi.mocked(fetch).mock.calls[0];
    expect(url).toBe(`https://test-api.service.hmrc.gov.uk/individuals/business/property/${path}/AA123456A/XAIS12345678910/annual/2025-26`);
    expect(options).toMatchObject({ method: 'PUT', headers: { Accept: 'application/vnd.hmrc.6.0+json', 'Gov-Test-Scenario': 'STATEFUL' } });
    expect(JSON.parse(String(options?.body))).toEqual(annualSubmission);
    expect(db.query.mock.calls.find(([sql]) => sql.includes('SET outcome = $1'))?.[1][0]).toBe('succeeded');
    expect(db.query.mock.calls.find(([sql]) => sql.includes('FROM public.record_businesses'))?.[1]).toEqual(['123', 'XAIS12345678910', businessType]);
  });

  it.each([
    ['uk-property', { ukProperty: { adjustments: { nonResidentLandlord: false } } }],
    ['foreign-property', { foreignProperty: [{ countryCode: 'FRA', allowances: { propertyIncomeAllowance: 10 } }] }],
  ])('retrieves a validated %s response with submittedOn', async (businessType, annualSubmission) => {
    const submission = { submittedOn: '2026-01-01T12:00:00Z', ...annualSubmission };
    vi.mocked(fetch).mockResolvedValueOnce(Response.json(submission));
    const response = await POST(request('retrieve', { businessType }));
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ submission });
    expect(vi.mocked(fetch).mock.calls[0][1]?.headers).toMatchObject({ Accept: 'application/vnd.hmrc.6.0+json', 'Gov-Test-Scenario': 'STATEFUL' });
  });

  it('rejects unexpected property success and malformed retrieval without pretending they were saved', async () => {
    const payload = { businessType: 'uk-property', annualSubmission: { ukProperty: { adjustments: { nonResidentLandlord: false } } } };
    vi.mocked(fetch).mockResolvedValueOnce(new Response(null, { status: 204 }));
    expect((await POST(request('submit', payload))).status).toBe(502);
    expect(db.query.mock.calls.find(([sql]) => sql.includes('SET outcome = $1'))?.[1][0]).toBe('unknown');
    vi.mocked(fetch).mockResolvedValueOnce(Response.json({ ukProperty: { adjustments: { nonResidentLandlord: false } } }));
    expect((await POST(request('retrieve', { businessType: 'uk-property' }))).status).toBe(502);
  });

  it('preserves property HMRC errors and classifies a server failure as unknown', async () => {
    const payload = { businessType: 'foreign-property', annualSubmission: { foreignProperty: [{ countryCode: 'FRA' }] } };
    vi.mocked(fetch).mockResolvedValueOnce(Response.json({ code: 'RULE_COUNTRY_CODE', message: 'Invalid country' }, { status: 400 }));
    const invalid = await POST(request('submit', payload));
    expect(invalid.status).toBe(400);
    expect(await invalid.json()).toMatchObject({ outcome: 'failed', details: { code: 'RULE_COUNTRY_CODE' } });
    vi.mocked(fetch).mockResolvedValueOnce(Response.json({ code: 'SERVER_ERROR', message: 'Unavailable' }, { status: 503 }));
    const unavailable = await POST(request('submit', payload));
    expect(unavailable.status).toBe(503);
    expect(await unavailable.json()).toMatchObject({ outcome: 'unknown' });
  });

  it.each([
    ['uk-property', '2025-26', { ukProperty: { allowances: { firstYearAllowanceOnPlantAndMachinery: 1 } } }],
    ['uk-property', '2025-26', { ukProperty: { adjustments: { balancingCharge: 1 } } }],
    ['uk-property', '2025-26', { ukProperty: { adjustments: { nonResidentLandlord: false, privateUseAdjustment: 0 }, allowances: { propertyIncomeAllowance: 1 } } }],
    ['uk-property', '2025-26', { ukProperty: { allowances: { propertyIncomeAllowance: 1, otherCapitalAllowance: 0 } } }],
    ['foreign-property', '2025-26', { foreignProperty: [{ countryCode: 'FRA' }, { countryCode: 'FRA' }] }],
    ['foreign-property', '2025-26', { foreignProperty: [{ propertyId: '8e8b8450-dc1b-4360-8109-7067337b42cb' }] }],
    ['foreign-property', '2026-27', { foreignProperty: [{ countryCode: 'FRA' }] }],
    ['foreign-property', '2026-27', { foreignProperty: [{ propertyId: 'invalid' }] }],
    ['uk-property', '2024-25', { ukProperty: {} }],
  ])('rejects unsupported or invalid %s %s payloads before token access', async (businessType, taxYear, annualSubmission) => {
    expect((await POST(request('submit', { businessType, taxYear, annualSubmission }))).status).toBe(400);
    expect(getCurrentHmrcAccessToken).not.toHaveBeenCalled();
    expect(fetch).not.toHaveBeenCalled();
  });

  it.each([
    ['uk-property', '2026-27', { ukProperty: { allowances: { firstYearAllowanceOnPlantAndMachinery: 1 } } }],
    ['foreign-property', '2026-27', { foreignProperty: [{ propertyId: '8e8b8450-dc1b-4360-8109-7067337b42cb', allowances: { structuredBuildingAllowance: [{ amount: 1, building: { number: '1', postcode: 'SW1A 2AA' } }] } }] }],
  ])('accepts supported %s %s schema', async (businessType, taxYear, annualSubmission) => {
    vi.mocked(fetch).mockResolvedValueOnce(new Response(null, { status: 200 }));
    expect((await POST(request('submit', { businessType, taxYear, annualSubmission }))).status).toBe(200);
  });
});
