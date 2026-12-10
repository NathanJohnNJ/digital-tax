// @vitest-environment jsdom
import { NextRequest } from 'next/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { buildClientPayload, getDeviceUtcOffset } from '@/client/fraud/clientData';
import { isFraudClientData } from '@/app/api/utils/hmrcFraudValidation';
import { POST } from '@/app/api/hmrc/userRestrictedAuth/businessSourceSummary/route';

const mocks = vi.hoisted(() => ({ query: vi.fn(), user: vi.fn(), token: vi.fn(), session: vi.fn() }));
vi.mock('@/lib/db', () => ({ pool: { query: mocks.query } }));
vi.mock('@/lib/appUser', () => ({ getAuthenticatedAppUser: mocks.user }));
vi.mock('@/lib/hmrcTokens', () => ({
  getCurrentHmrcAccessToken: mocks.token,
  markCurrentHmrcAuthorizationRequired: vi.fn(),
}));
vi.mock('@/lib/auth0', () => ({ auth0: { getSession: mocks.session } }));

describe('device timezone on Sandbox BSAS requests', () => {
  beforeEach(() => {
    localStorage.clear();
    vi.spyOn(window.screen, 'width', 'get').mockReturnValue(1920);
    vi.spyOn(window.screen, 'height', 'get').mockReturnValue(1080);
    vi.spyOn(window.screen, 'colorDepth', 'get').mockReturnValue(24);
    mocks.user.mockResolvedValue({ id: 'test-user' });
    mocks.query.mockResolvedValue({ rows: [{ id: 'owned' }] });
    mocks.token.mockResolvedValue({ ok: true, accessToken: 'test-token' });
    mocks.session.mockResolvedValue({ user: { sub: 'test-subject' } });
    vi.stubEnv('APP_NAME', 'Test');
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(Response.json({ businessSources: [] })));
  });
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
  });

  it.each([
    [0, 'UTC+00:00'],
    [-60, 'UTC+01:00'],
    [480, 'UTC-08:00'],
    [-345, 'UTC+05:45'],
    [210, 'UTC-03:30'],
  ])('converts device offset %i minutes to %s', (offset, expected) => {
    vi.spyOn(Date.prototype, 'getTimezoneOffset').mockReturnValue(offset);
    expect(getDeviceUtcOffset()).toBe(expected);
  });

  it('uses the date-specific device offset, including a daylight-saving change', () => {
    vi.spyOn(Date.prototype, 'getTimezoneOffset').mockImplementation(function (this: Date) {
      return this.getUTCMonth() === 0 ? 300 : 240;
    });
    expect(getDeviceUtcOffset(new Date('2026-01-15T12:00:00Z'))).toBe('UTC-05:00');
    expect(getDeviceUtcOffset(new Date('2026-07-15T12:00:00Z'))).toBe('UTC-04:00');
  });

  it.each(['self-employment', 'uk-property', 'foreign-property'])(
    'passes the browser device offset through validation to a mocked %s BSAS request',
    async (businessType) => {
      vi.spyOn(Date.prototype, 'getTimezoneOffset').mockReturnValue(-345);
      const clientData = await buildClientPayload();
      expect(clientData.timezone).toBe('UTC+05:45');
      expect(isFraudClientData(clientData)).toBe(true);
      const response = await POST(new NextRequest('http://localhost/api/hmrc/userRestrictedAuth/businessSourceSummary', {
        method: 'POST',
        body: JSON.stringify({
          action: 'list', nino: 'AA123456A', businessId: 'XAIS12345678910',
          businessType, taxYear: '2025-26', clientData,
        }),
      }));
      expect(response.status).toBe(200);
      expect(fetch).toHaveBeenCalledOnce();
      const [url, options] = vi.mocked(fetch).mock.calls[0];
      expect(String(url)).toMatch(/^https:\/\/test-api\.service\.hmrc\.gov\.uk\//);
      expect(new Headers(options?.headers).get('Gov-Client-Timezone')).toBe('UTC+05:45');
    },
  );

  it('rejects a malformed timezone and browser-submitted identity before calling HMRC', async () => {
    for (const clientData of [{ timezone: 'UTC+99:00' }, { timezone: 'UTC+05:45', userIds: 'forged' }]) {
      const response = await POST(new NextRequest('http://localhost/api/hmrc/userRestrictedAuth/businessSourceSummary', {
        method: 'POST',
        body: JSON.stringify({
          action: 'list', nino: 'AA123456A', businessId: 'XAIS12345678910',
          businessType: 'self-employment', taxYear: '2025-26', clientData,
        }),
      }));
      expect(response.status).toBe(400);
    }
    expect(fetch).not.toHaveBeenCalled();
  });
});
