import { NextRequest } from 'next/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { POST as bsas } from '@/app/api/hmrc/userRestrictedAuth/businessSourceSummary/route';
import { POST as foreign } from '@/app/api/hmrc/userRestrictedAuth/foreignPropertyDetails/route';

const mocks = vi.hoisted(() => ({ query: vi.fn(), auth: vi.fn(), token: vi.fn(), mark: vi.fn() }));
vi.mock('@/lib/db', () => ({ pool: { query: mocks.query } }));
vi.mock('@/lib/appUser', () => ({ getAuthenticatedAppUser: mocks.auth }));
vi.mock('@/lib/hmrcTokens', () => ({ getCurrentHmrcAccessToken: mocks.token, markCurrentHmrcAuthorizationRequired: mocks.mark }));
vi.mock('@/app/api/utils/buildFraudPreventionHeaders', () => ({ buildFraudPreventionHeaders: vi.fn().mockResolvedValue({ 'Gov-Client-Connection-Method': 'WEB_APP_VIA_SERVER' }) }));

const businessId = 'XAIS12345678910';
const nino = 'AA123456A';
const id = '717f3a7a-db8e-11e9-8a34-2a2ae2dbcce4';
const base = { nino, businessId, clientData: {} };
function req(body: unknown) {
  return new NextRequest('http://localhost/api/test', {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
  });
}
function ok(data: unknown, status = 200) { return new Response(JSON.stringify(data), { status }); }

beforeEach(() => {
  mocks.auth.mockReset().mockResolvedValue({ id: '123' });
  mocks.query.mockReset().mockResolvedValue({ rows: [{ id: 'owned' }] });
  mocks.token.mockReset().mockResolvedValue({ ok: true, accessToken: 'secret' });
  mocks.mark.mockReset();
  vi.stubGlobal('fetch', vi.fn());
});

describe('Sandbox BSAS', () => {
  const query = { ...base, businessType: 'self-employment', taxYear: '2025-26' };
  it('authenticates, checks active business ownership and rejects malformed inputs', async () => {
    mocks.auth.mockResolvedValueOnce(null);
    expect((await bsas(req({ ...query, action: 'trigger' }))).status).toBe(401);
    expect((await bsas(req({ ...query, action: 'trigger', taxYear: '2024-25' }))).status).toBe(400);
    expect((await bsas(req({ ...query, action: 'retrieve', calculationId: '../x' }))).status).toBe(400);
    mocks.query.mockResolvedValueOnce({ rows: [] });
    expect((await bsas(req({ ...query, action: 'list' }))).status).toBe(404);
    expect(fetch).not.toHaveBeenCalled();
  });

  it('triggers v7 with the documented accounting period and no client-controlled headers', async () => {
    vi.mocked(fetch).mockResolvedValueOnce(ok({ calculationId: id }));
    const response = await bsas(req({ ...query, action: 'trigger' }));
    expect(response.status).toBe(200);
    expect(mocks.query).toHaveBeenCalledWith(expect.stringContaining('is_active = true'), ['123', businessId, 'self-employment']);
    const [url, init] = vi.mocked(fetch).mock.calls[0];
    expect(url).toBe(`https://test-api.service.hmrc.gov.uk/individuals/self-assessment/adjustable-summary/${nino}/trigger`);
    expect(init?.method).toBe('POST');
    expect(init?.headers).toMatchObject({ Accept: 'application/vnd.hmrc.7.0+json', Authorization: 'Bearer secret' });
    expect(JSON.parse(String(init?.body))).toEqual({ accountingPeriod: { startDate: '2025-04-06', endDate: '2026-04-05' }, typeOfBusiness: 'self-employment', businessId });
    expect((await bsas(req({ ...query, action: 'trigger', headers: { Authorization: 'Bearer fake' } }))).status).toBe(400);
  });

  it('lists only the requested business and retrieves a matching calculation', async () => {
    vi.mocked(fetch).mockResolvedValueOnce(ok({ businessSources: [{ businessId, typeOfBusiness: 'self-employment', taxYear: '2025-26', accountingPeriod: {}, summaries: [{ calculationId: id, requestedDateTime: '2026-01-01T00:00:00Z', summaryStatus: 'valid', adjustedSummary: false }] }] }));
    expect((await bsas(req({ ...query, action: 'list' }))).status).toBe(200);
    expect(String(vi.mocked(fetch).mock.calls[0][0])).toContain(`/2025-26?businessId=${businessId}&typeOfBusiness=self-employment`);
    vi.mocked(fetch).mockResolvedValueOnce(ok({ metadata: { calculationId: id, nino, taxYear: '2025-26', requestedDateTime: '2026-01-01T00:00:00Z', summaryStatus: 'valid' }, inputs: { businessId }, adjustableSummaryCalculation: { totalIncome: 20 } }));
    expect((await bsas(req({ ...query, action: 'retrieve', calculationId: id }))).status).toBe(200);
    expect(String(vi.mocked(fetch).mock.calls[1][0])).toContain(`/self-employment/${id}/2025-26`);
  });

  it('rejects mismatched summaries and instructs checks after uncertain trigger outcomes', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    vi.mocked(fetch).mockResolvedValueOnce(ok({ businessSources: [{ businessId: 'other', typeOfBusiness: 'self-employment', taxYear: '2025-26', accountingPeriod: {}, summaries: [] }] }));
    expect((await bsas(req({ ...query, action: 'list' }))).status).toBe(502);
    vi.mocked(fetch).mockRejectedValueOnce(new Error('secret'));
    const response = await bsas(req({ ...query, action: 'trigger' }));
    expect(response.status).toBe(502);
    expect((await response.json()).error).toContain('Check the summary list');
    vi.restoreAllMocks();
  });

  it.each([408, 500, 503])('preserves a %s trigger error and advises checking before retrying', async (status) => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const correlationId = 'bc3fd7f9-47c6-40d1-8c4f-0266200f7df1';
    vi.mocked(fetch).mockResolvedValueOnce(Response.json({
      code: 'SERVER_ERROR', message: `Problem with Bearer secret for ${nino}`,
    }, { status, headers: { 'X-CorrelationId': correlationId } }));
    const response = await bsas(req({ ...query, action: 'trigger' }));
    const body = await response.json();
    expect(response.status).toBe(status);
    expect(response.headers.get('X-CorrelationId')).toBe(correlationId);
    expect(body).toMatchObject({
      status, outcome: 'unknown',
      error: expect.stringContaining('Check the summary list and independent evidence before triggering again'),
      details: { code: 'SERVER_ERROR', message: 'Problem with [redacted] for [redacted]' },
    });
    expect(JSON.stringify(body)).not.toContain('secret');
    expect(JSON.stringify(body)).not.toContain(nino);
    expect(fetch).toHaveBeenCalledTimes(1);
    vi.restoreAllMocks();
  });

  it.each([
    ['trigger', 400, 'RULE_ACCOUNTING_PERIOD_NOT_ENDED'],
    ['trigger', 422, 'RULE_REQUEST_CANNOT_BE_FULFILLED'],
    ['list', 503, 'SERVER_ERROR'],
    ['retrieve', 408, 'SERVER_ERROR'],
  ] as const)('leaves %s %s errors unchanged', async (action, status, code) => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    vi.mocked(fetch).mockResolvedValueOnce(ok({ code, message: 'HMRC rejected the request' }, status));
    const response = await bsas(req({ ...query, action, ...(action === 'retrieve' && { calculationId: id }) }));
    expect(response.status).toBe(status);
    expect(await response.json()).toEqual({
      status, error: 'HMRC rejected the request', details: { code, message: 'HMRC rejected the request' },
    });
    vi.restoreAllMocks();
  });

  it('preserves documented error status and invalidates authorization on 401', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    vi.mocked(fetch).mockResolvedValueOnce(ok({ code: 'UNAUTHORIZED', message: 'Unauthorized' }, 401));
    expect((await bsas(req({ ...query, action: 'list' }))).status).toBe(401);
    expect(mocks.mark).toHaveBeenCalled();
    vi.restoreAllMocks();
  });
});

describe('Sandbox foreign-property details', () => {
  const query = { ...base, taxYear: '2026-27' };
  it('enforces year boundary, ownership and create schema', async () => {
    expect((await foreign(req({ ...query, taxYear: '2025-26', action: 'retrieve' }))).status).toBe(400);
    expect((await foreign(req({ ...query, action: 'create', attemptId: id, property: { propertyName: 'House', countryCode: 'FR' } }))).status).toBe(400);
    expect((await foreign(req({ ...query, action: 'create', attemptId: id, property: { propertyName: 'House', countryCode: 'FRA', endDate: '2027-01-01' } }))).status).toBe(400);
    expect((await foreign(req({ ...query, action: 'create', attemptId: id, property: { propertyName: 'House', countryCode: 'FRA', endDate: '2026-04-05', endReason: 'disposal' } }))).status).toBe(400);
    mocks.query.mockResolvedValueOnce({ rows: [] });
    expect((await foreign(req({ ...query, action: 'retrieve' }))).status).toBe(404);
    expect(fetch).not.toHaveBeenCalled();
  });

  it('retrieves through the v6 Sandbox endpoint', async () => {
    vi.mocked(fetch).mockResolvedValueOnce(ok({ foreignPropertyDetails: [{ propertyId: id, propertyName: 'House', countryCode: 'FRA', submittedOn: '2026-05-01T00:00:00Z' }] }));
    expect((await foreign(req({ ...query, action: 'retrieve' }))).status).toBe(200);
    const [url, init] = vi.mocked(fetch).mock.calls[0];
    expect(url).toBe(`https://test-api.service.hmrc.gov.uk/individuals/business/property/foreign/${nino}/${businessId}/details/2026-27`);
    expect(init?.method).toBe('GET');
    expect(init?.headers).toMatchObject({ Accept: 'application/vnd.hmrc.6.0+json', Authorization: 'Bearer secret' });
  });

  it('rejects duplicate IDs in a retrieved list regardless of UUID letter case', async () => {
    const property = { propertyId: id, propertyName: 'House', countryCode: 'FRA', submittedOn: '2026-05-01T00:00:00Z' };
    vi.mocked(fetch).mockResolvedValueOnce(Response.json({ foreignPropertyDetails: [property, { ...property, propertyId: id.toUpperCase() }] }));
    const response = await foreign(req({ ...query, action: 'retrieve' }));
    expect(response.status).toBe(502);
  });
});
