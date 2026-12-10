import { NextRequest } from 'next/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { POST } from '@/app/api/hmrc/fraud/feedback/route';
import { projectHmrcFeedback } from '@/app/api/utils/hmrcFeedbackProjection';

const mocks = vi.hoisted(() => ({ session: vi.fn(), token: vi.fn() }));
vi.mock('@/lib/auth0', () => ({ auth0: { getSession: mocks.session } }));
vi.mock('@/app/actions/requestAppAccessToken', () => ({ requestAppAccessToken: mocks.token }));

const secret = 'DO-NOT-EXPOSE-fixture-secret';
const api = 'property-business-mtd';
const source = {
  requests: [{
    path: `/individuals/business/property/uk/AA123456A/XAIS12345678910/cumulative/2025-26?secret=${secret}`,
    method: 'PUT', requestTimestamp: '2026-04-06T00:00:00Z', code: 'INVALID_HEADERS',
    headers: [
      { header: 'gov-client-timezone', value: secret, code: 'INVALID_HEADER', errors: [`value ${secret}`], warnings: [] },
      { header: 'gov-client-public-port', code: 'MISSING_HEADER', errors: ['Header required'], warnings: [] },
      { header: 'gov-client-multi-factor', value: secret, code: 'POTENTIALLY_INVALID_HEADER', errors: [], warnings: [secret] },
      { header: 'gov-client-user-ids', value: secret, code: 'VALID_HEADER', errors: [], warnings: [] },
      { header: secret, value: secret, code: secret, errors: [], warnings: [] },
    ],
    crossValidation: [{ headers: ['gov-vendor-forwarded', 'gov-client-public-ip', secret], code: 'INVALID_HEADERS', errors: [secret] }],
  }],
};

function request(body: unknown = { api }, extra: Record<string, string> = {}) {
  return new NextRequest('http://localhost/api/hmrc/fraud/feedback', {
    method: 'POST', headers: { 'Content-Type': 'application/json', ...extra }, body: JSON.stringify(body),
  });
}

beforeEach(() => {
  vi.stubEnv('NODE_ENV', 'test');
  vi.stubEnv('TESTING_ALLOWED_USER_EMAILS', 'tester@example.test');
  vi.stubEnv('HMRC_ENABLE_SANDBOX_TEST_TOOLS', '');
  mocks.session.mockResolvedValue({ user: { sub: 'auth0|fixture', email: 'Tester@example.test', email_verified: true } });
  mocks.token.mockResolvedValue({ ok: true, tokens: { access_token: secret, expires_in: 100 } });
  vi.stubGlobal('fetch', vi.fn().mockResolvedValue(Response.json(source)));
});
afterEach(() => { vi.unstubAllEnvs(); vi.unstubAllGlobals(); });

describe('value-free HMRC Sandbox feedback route', () => {
  it('uses a server token, v1 Sandbox feedback and only returns projected issue metadata', async () => {
    const log = vi.spyOn(console, 'log').mockImplementation(() => {});
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    const response = await POST(request({ api }, { Authorization: 'Bearer forged', 'Gov-Client-Public-IP': 'forged' }));
    expect(response.status).toBe(200);
    expect(response.headers.get('Cache-Control')).toBe('private, no-store');
    expect(response.headers.has('Set-Cookie')).toBe(false);
    const body = await response.text();
    expect(JSON.parse(body)).toEqual({ requests: [{
      endpoint: 'UK property cumulative update', method: 'PUT', code: 'INVALID_HEADERS',
      headers: [
        { header: 'gov-client-timezone', code: 'INVALID_HEADER', errors: 1, warnings: 0 },
        { header: 'gov-client-public-port', code: 'MISSING_HEADER', errors: 1, warnings: 0 },
        { header: 'gov-client-multi-factor', code: 'POTENTIALLY_INVALID_HEADER', errors: 0, warnings: 1 },
        { header: 'unknown', code: 'UNKNOWN', errors: 0, warnings: 0 },
      ],
      crossValidation: [{ headers: ['gov-vendor-forwarded', 'gov-client-public-ip', 'unknown'], code: 'INVALID_HEADERS', errors: 1 }],
    }] });
    for (const sensitive of [secret, 'AA123456A', 'XAIS12345678910', '2026-04-06', 'Header required', 'forged']) {
      expect(body).not.toContain(sensitive);
    }
    expect(mocks.token).toHaveBeenCalledOnce();
    expect(mocks.token).toHaveBeenCalledWith();
    expect(fetch).toHaveBeenCalledWith(
      'https://test-api.service.hmrc.gov.uk/test/fraud-prevention-headers/property-business-mtd/validation-feedback?connectionMethod=WEB_APP_VIA_SERVER',
      expect.objectContaining({ method: 'GET', cache: 'no-store', redirect: 'error',
        headers: { Accept: 'application/vnd.hmrc.1.0+json', Authorization: `Bearer ${secret}` } }),
    );
    expect(log).not.toHaveBeenCalled();
    expect(error).not.toHaveBeenCalled();
  });

  it.each([
    null,
    { user: { sub: 'test', email: 'other@example.test', email_verified: true } },
    { user: { sub: 'test', email: 'tester@example.test', email_verified: false } },
    { user: { sub: 'test', email: 'tester@example.test' } },
    { user: { email: 'tester@example.test', email_verified: true } },
  ])('denies a missing, unverified or non-allowlisted session', async (session) => {
    mocks.session.mockResolvedValue(session);
    const response = await POST(request());
    expect(response.status).toBe(403);
    expect(response.headers.get('Cache-Control')).toBe('private, no-store');
    expect(mocks.token).not.toHaveBeenCalled();
    expect(fetch).not.toHaveBeenCalled();
  });

  it('disables the tool in production unless explicitly enabled', async () => {
    vi.stubEnv('NODE_ENV', 'production');
    expect((await POST(request())).status).toBe(403);
    expect(fetch).not.toHaveBeenCalled();
    vi.stubEnv('HMRC_ENABLE_SANDBOX_TEST_TOOLS', 'true');
    expect((await POST(request())).status).toBe(200);
  });

  it.each([
    {},
    { api: 'vat-mtd' },
    { api: '../oauth/token' },
    { api, token: secret },
    { api, clientData: {} },
  ])('rejects invalid selections or extra untrusted fields', async (body) => {
    expect((await POST(request(body))).status).toBe(400);
    expect(mocks.token).not.toHaveBeenCalled();
    expect(fetch).not.toHaveBeenCalled();
  });

  it('rejects oversized or malformed JSON before requesting a token', async () => {
    expect((await POST(request({ api: 'x'.repeat(2000) }))).status).toBe(400);
    expect((await POST(new NextRequest('http://localhost/api/hmrc/fraud/feedback', {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{',
    }))).status).toBe(400);
    expect(mocks.token).not.toHaveBeenCalled();
  });

  it.each([
    'business-details-mtd',
    'obligations-mtd',
    'self-employment-business-mtd',
    'property-business-mtd',
    'business-source-adjustable-summary-mtd',
  ])('supports the documented Sandbox API identifier %s', async (selected) => {
    vi.mocked(fetch).mockResolvedValueOnce(Response.json({ requests: [] }));
    const response = await POST(request({ api: selected }));
    expect(response.status).toBe(200);
    expect(fetch).toHaveBeenCalledWith(
      `https://test-api.service.hmrc.gov.uk/test/fraud-prevention-headers/${selected}/validation-feedback?connectionMethod=WEB_APP_VIA_SERVER`,
      expect.objectContaining({ method: 'GET' }),
    );
    expect(await response.json()).toEqual({ requests: [] });
  });

  it('rejects cross-site and non-JSON requests before requesting a token', async () => {
    expect((await POST(request({ api }, { 'sec-fetch-site': 'cross-site' }))).status).toBe(400);
    expect((await POST(request({ api }, { 'sec-fetch-site': 'same-site' }))).status).toBe(400);
    expect((await POST(request({ api }, { 'content-type': 'text/plain' }))).status).toBe(400);
    expect(mocks.token).not.toHaveBeenCalled();
  });

  it('preserves upstream error status but never forwards token errors or HMRC bodies', async () => {
    mocks.token.mockResolvedValueOnce({ ok: false, status: 401, body: { access_token: secret } });
    let response = await POST(request());
    expect(response.status).toBe(401);
    expect(await response.text()).not.toContain(secret);
    expect(fetch).not.toHaveBeenCalled();
    vi.mocked(fetch).mockResolvedValueOnce(Response.json({ code: secret, message: secret }, { status: 429 }));
    response = await POST(request());
    expect(response.status).toBe(429);
    expect(await response.text()).not.toContain(secret);
  });

  it.each([
    new Response('invalid json'),
    Response.json({ requests: [{ path: secret, method: 'GET', code: 'VALID_HEADERS', headers: 'invalid' }] }),
    new Response(null, { status: 204 }),
    new Response('x'.repeat(2_000_001)),
  ])('fails closed on malformed, unexpected or oversized upstream responses', async (upstream) => {
    vi.mocked(fetch).mockResolvedValueOnce(upstream);
    const response = await POST(request());
    expect(response.status).toBe(502);
    expect(await response.text()).not.toContain(secret);
    expect(response.headers.get('Cache-Control')).toBe('private, no-store');
  });

  it('does not expose exception details', async () => {
    vi.mocked(fetch).mockRejectedValueOnce(new Error(secret));
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    const response = await POST(request());
    expect(response.status).toBe(502);
    expect(await response.text()).not.toContain(secret);
    expect(error).not.toHaveBeenCalled();
  });
});

describe('feedback projection', () => {
  it('returns an empty list for no recorded endpoints, not a pass', () => {
    expect(projectHmrcFeedback(api, { requests: [] })).toEqual({ requests: [] });
  });

  it('maps unrecognized path, method and codes to fixed unknowns', () => {
    const result = projectHmrcFeedback(api, { requests: [{
      path: secret, method: secret, code: secret, requestTimestamp: '2026-04-06T00:00:00Z',
      headers: [{ header: secret, code: secret, errors: [], warnings: [] }],
      crossValidation: [{ headers: [secret], code: secret, errors: [secret] }],
    }] });
    expect(result).toEqual({ requests: [{
      endpoint: 'Other endpoint', method: 'UNKNOWN', code: 'UNKNOWN',
      headers: [{ header: 'unknown', code: 'UNKNOWN', errors: 0, warnings: 0 }],
      crossValidation: [{ headers: ['unknown'], code: 'UNKNOWN', errors: 1 }],
    }] });
    expect(JSON.stringify(result)).not.toContain(secret);
  });

  it('retains warnings and cross-check errors even if their codes say valid', () => {
    const result = projectHmrcFeedback(api, { requests: [{
      path: '/not-recognized', method: 'GET', code: 'VALID_HEADERS', requestTimestamp: '2026-04-06T00:00:00Z',
      headers: [{ header: 'gov-client-timezone', code: 'VALID_HEADER', errors: [], warnings: [secret] }],
      crossValidation: [{ headers: ['gov-vendor-forwarded'], code: 'VALID_HEADERS', errors: [secret] }],
    }] });
    expect(result?.requests[0].headers).toEqual([{ header: 'gov-client-timezone', code: 'VALID_HEADER', errors: 0, warnings: 1 }]);
    expect(result?.requests[0].crossValidation).toEqual([{ headers: ['gov-vendor-forwarded'], code: 'VALID_HEADERS', errors: 1 }]);
    expect(JSON.stringify(result)).not.toContain(secret);
  });

  it('identifies the documented Sandbox scenario header without exposing its value or messages', () => {
    const result = projectHmrcFeedback('business-details-mtd', { requests: [{
      path: '/individuals/business/details/AA123456A/list', method: 'GET', code: 'INVALID_HEADERS',
      requestTimestamp: '2026-04-06T00:00:00Z',
      headers: [{ header: 'Gov-Test-Scenario', value: secret, code: 'TEST_SCENARIO_HEADER', errors: [], warnings: [secret] }],
      crossValidation: [],
    }] });
    expect(result?.requests[0].headers).toEqual([{ header: 'gov-test-scenario', code: 'TEST_SCENARIO_HEADER', errors: 0, warnings: 1 }]);
    expect(JSON.stringify(result)).not.toContain(secret);
  });
});
