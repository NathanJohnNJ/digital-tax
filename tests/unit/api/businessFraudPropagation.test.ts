import { NextRequest } from 'next/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { POST as businessList } from '@/app/api/hmrc/userRestrictedAuth/businessList/route';
import { POST as businessDetails } from '@/app/api/hmrc/userRestrictedAuth/businessDetails/route';
import { POST as accountingType } from '@/app/api/records/accounting-type/route';

const mocks = vi.hoisted(() => ({ query: vi.fn(), auth: vi.fn(), session: vi.fn(), token: vi.fn() }));
vi.mock('@/lib/db', () => ({ pool: { query: mocks.query } }));
vi.mock('@/lib/appUser', () => ({ getAuthenticatedAppUser: mocks.auth }));
vi.mock('@/lib/auth0', () => ({ auth0: { getSession: mocks.session } }));
vi.mock('@/lib/hmrcTokens', () => ({ getCurrentHmrcAccessToken: mocks.token, markCurrentHmrcAuthorizationRequired: vi.fn() }));

const nino = 'AA123456A';
const businessId = 'XAIS12345678910';
const requests = [
  { route: businessList, body: { nino, clientData: {} } },
  { route: businessDetails, body: { nino, businessID: businessId, clientData: {} } },
  { route: accountingType, body: { action: 'retrieve', nino, businessId, taxYear: '2025-26', clientData: {} } },
];

beforeEach(() => {
  vi.stubEnv('HMRC_CLIENT_PUBLIC_IP_HEADER', 'x-trusted-client');
  vi.stubEnv('HMRC_CLIENT_PUBLIC_PORT_HEADER', 'x-trusted-port');
  vi.stubEnv('SERVER_PUBLIC_IP', '192.0.2.10');
  vi.stubEnv('APP_NAME', 'Fixture');
  vi.stubEnv('LICENSE_KEY', '');
  mocks.auth.mockReset().mockResolvedValue({ id: '123' });
  mocks.session.mockReset().mockResolvedValue({ user: { sub: 'fixture' } });
  mocks.token.mockReset().mockResolvedValue({ ok: true, accessToken: 'fixture-token' });
  mocks.query.mockReset().mockImplementation(async (sql: string) => {
    if (sql.includes('SELECT ni_number')) return { rows: [{ ni_number: nino }] };
    if (sql.includes('FROM public.record_businesses')) return { rows: [{ id: 'fixture' }] };
    return { rows: [] };
  });
  vi.stubGlobal('fetch', vi.fn().mockImplementation(async (url: string) => {
    if (url.endsWith('/list')) return Response.json({ listOfBusinesses: [{ businessId, typeOfBusiness: 'self-employment' }] });
    if (url.endsWith('/accounting-type')) return Response.json({ accountingType: 'CASH' });
    return Response.json({ businessId, typeOfBusiness: 'self-employment' });
  }));
});
afterEach(() => { vi.unstubAllEnvs(); vi.unstubAllGlobals(); });

describe('business details Sandbox fraud header propagation', () => {
  it.each([
    ['public proxy fixture', '198.51.100.25', true],
    ['loopback proxy fixture', '127.0.0.1', false],
    ['private proxy fixture', '192.168.1.2', false],
  ] as const)('uses the shared builder for all three reads with %s', async (_label, ip, present) => {
    for (const { route, body } of requests) {
      const response = await route(new NextRequest('http://localhost/api/test', {
        method: 'POST', headers: { 'x-trusted-client': ip, 'x-trusted-port': '54321' }, body: JSON.stringify(body),
      }));
      expect(response.status).toBe(200);
      const headers = new Headers(vi.mocked(fetch).mock.calls.at(-1)?.[1]?.headers);
      expect(headers.get('Gov-Test-Scenario')).toBe('STATEFUL');
      expect(headers.get('Accept')).toBe('application/vnd.hmrc.2.0+json');
      for (const name of ['Gov-Client-Public-IP', 'Gov-Client-Public-IP-Timestamp', 'Gov-Client-Public-Port',
        'Gov-Vendor-Public-IP', 'Gov-Vendor-Forwarded']) expect(headers.has(name)).toBe(present);
      expect(headers.has('Gov-Client-Multi-Factor')).toBe(false);
    }
    expect(fetch).toHaveBeenCalledTimes(3);
  });
});
