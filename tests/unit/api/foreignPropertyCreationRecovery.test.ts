import { EventEmitter } from 'node:events';
import { NextRequest } from 'next/server';
import { beforeEach, afterEach, describe, expect, it, vi } from 'vitest';
import { GET, PATCH, POST } from '@/app/api/hmrc/userRestrictedAuth/foreignPropertyDetails/route';

const mocks = vi.hoisted(() => ({ query: vi.fn(), connect: vi.fn(), auth: vi.fn(), token: vi.fn(), mark: vi.fn() }));
vi.mock('@/lib/db', () => ({ pool: { query: mocks.query, connect: mocks.connect } }));
vi.mock('@/lib/appUser', () => ({ getAuthenticatedAppUser: mocks.auth }));
vi.mock('@/lib/hmrcTokens', () => ({ getCurrentHmrcAccessToken: mocks.token, markCurrentHmrcAuthorizationRequired: mocks.mark }));
vi.mock('@/app/api/utils/buildFraudPreventionHeaders', () => ({ buildFraudPreventionHeaders: vi.fn().mockResolvedValue({}) }));

const businessId = 'XAIS12345678910';
const recordBusinessId = '717f3a7a-db8e-11e9-8a34-2a2ae2dbcce4';
const id1 = '8e8b8450-dc1b-4360-8109-7067337b42cb';
const id2 = 'e2fa8e4a-6666-4c36-9929-7654972d2511';
const propertyId = '7bd2fc42-f3d9-4c1a-874d-02f87510677c';
const base = { action: 'create', nino: 'AA123456A', businessId, taxYear: '2026-27', clientData: {},
  attemptId: id1, property: { propertyName: 'Synthetic House', countryCode: 'FRA' } };
type Row = { id: string; user: string; business: string; year: string; payload: typeof base.property; key: string;
  propertyKey: string; outcome: string; propertyId: string | null; decision: string | null; note: string | null; old: boolean };
let rows: Row[];
let locked: boolean;
let failInsert: boolean;
let failUpdate: boolean;
let failGuardCheck: boolean;
let connections: FakeClient[];

class FakeClient extends EventEmitter {
  hasLock = false;
  release = vi.fn();
  query = vi.fn(async (sql: string, args: unknown[] = []) => {
    if (sql === 'BEGIN' || sql === 'SELECT 1' || sql === 'COMMIT' || sql === 'ROLLBACK') {
      if (sql === 'SELECT 1' && failGuardCheck) throw new Error('guard connection unavailable SECRET');
      if (sql === 'COMMIT' || sql === 'ROLLBACK') { if (this.hasLock) locked = false; this.hasLock = false; }
      return { rows: [] };
    }
    if (sql.includes('pg_try_advisory_xact_lock')) {
      if (locked) return { rows: [{ acquired: false }] };
      locked = true; this.hasLock = true;
      return { rows: [{ acquired: true }] };
    }
    if (sql.includes('SELECT c.record_business_id')) {
      const row = rows.find((r) => r.id === args[0] && r.user === args[1] && args[2] === businessId);
      return { rows: row ? [{ recordBusinessId: row.business }] : [] };
    }
    if (sql.includes('SELECT request_key')) {
      const row = rows.find((r) => r.id === args[0] && r.user === args[1]);
      return { rows: row ? [{ requestKey: row.key, outcome: row.outcome, propertyId: row.propertyId }] : [] };
    }
    if (sql.includes('SELECT id FROM public.record_foreign_property_creations')) {
      const row = rows.find((r) => r.user === args[0] && r.business === args[1]
        && ['pending', 'unknown'].includes(r.outcome) && !r.decision);
      return { rows: row ? [{ id: row.id }] : [] };
    }
    if (sql.includes('SELECT id::text AS id, outcome')) {
      const row = rows.find((r) => r.user === args[0] && r.business === args[1] && r.propertyKey === args[3]
        && (r.outcome === 'succeeded' || r.decision === 'received'));
      return { rows: row ? [{ id: row.id, outcome: row.outcome, requestKey: row.key, propertyId: row.propertyId, decision: row.decision }] : [] };
    }
    if (sql.includes('INSERT INTO public.record_foreign_property_creations')) {
      if (failInsert) throw new Error('schema missing SECRET');
      if (rows.some((r) => r.id === args[0] || (r.user === args[1] && r.business === args[2] && ['pending', 'unknown'].includes(r.outcome) && !r.decision))) return { rows: [] };
      rows.push({ id: String(args[0]), user: String(args[1]), business: String(args[2]), year: String(args[4]),
        payload: JSON.parse(String(args[5])), key: String(args[6]), propertyKey: String(args[7]), outcome: 'pending', propertyId: null, decision: null, note: null, old: false });
      return { rows: [{ id: args[0] }] };
    }
    if (sql.includes('SET outcome = $3')) {
      if (failUpdate) throw new Error('failed write SECRET');
      const row = rows.find((r) => r.id === args[0] && r.user === args[1] && r.outcome === 'pending' && !r.decision);
      if (!row) return { rows: [] };
      row.outcome = String(args[2]); row.propertyId = args[5] as string | null;
      return { rows: [{ id: row.id }] };
    }
    if (sql.includes('SET reconciliation_decision')) {
      const row = rows.find((r) => r.id === args[0] && r.user === args[1] && ['pending', 'unknown'].includes(r.outcome)
        && !r.decision && (r.outcome === 'unknown' || r.old));
      if (!row) return { rows: [] };
      row.decision = String(args[2]); row.note = String(args[3]);
      return { rows: [{ id: row.id }] };
    }
    throw new Error('Unexpected mocked query');
  });
}
function req(body: unknown, method = 'POST') {
  return new NextRequest('http://localhost/api/test', { method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
}
function history() { return new NextRequest(`http://localhost/api/test?businessId=${businessId}`); }
function patch(decision = 'not-received') { return req({ businessId, attemptId: id1, decision, note: 'Checked independent evidence', confirmed: true }, 'PATCH'); }

beforeEach(() => {
  rows = []; locked = false; failInsert = false; failUpdate = false; failGuardCheck = false; connections = [];
  mocks.auth.mockReset().mockResolvedValue({ id: '1' });
  mocks.token.mockReset().mockResolvedValue({ ok: true, accessToken: 'SECRET' });
  mocks.mark.mockReset();
  mocks.connect.mockReset().mockImplementation(async () => { const client = new FakeClient(); connections.push(client); return client; });
  mocks.query.mockReset().mockImplementation(async (sql: string, args: unknown[]) => {
    if (sql.includes('FROM public.record_businesses')) return { rows: args[0] === '1' ? [{ id: recordBusinessId }] : [] };
    if (sql.includes('FROM public.record_foreign_property_creations')) return { rows: rows.filter((r) => r.user === args[0] && args[1] === businessId).map((r) => ({
      attemptId: r.id, taxYear: r.year, payload: r.payload, outcome: r.outcome, propertyId: r.propertyId,
      reconciliationDecision: r.decision, reconciliationNote: r.note,
    })) };
    throw new Error('Unexpected mocked pool query');
  });
  vi.spyOn(console, 'error').mockImplementation(() => undefined);
  vi.stubGlobal('fetch', vi.fn());
});
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); });

describe('durable Sandbox foreign property creation', () => {
  it('records pending before sending, persists success and replays without another write, including a new UUID', async () => {
    vi.mocked(fetch).mockImplementationOnce(async (url, init) => {
      expect(rows).toHaveLength(1);
      expect(rows[0].outcome).toBe('pending');
      expect(url).toBe(`https://test-api.service.hmrc.gov.uk/individuals/business/property/foreign/${base.nino}/${businessId}/details/2026-27`);
      expect(init).toMatchObject({ method: 'POST', redirect: 'manual', headers: { Accept: 'application/vnd.hmrc.6.0+json', 'Gov-Test-Scenario': 'STATEFUL' } });
      expect(JSON.parse(String(init?.body))).toEqual(base.property);
      return Response.json({ propertyId });
    });
    expect(await (await POST(req(base))).json()).toMatchObject({ propertyId, attemptId: id1 });
    expect(rows[0].outcome).toBe('succeeded');
    expect((await (await GET(history())).json()).attempts[0]).toMatchObject({ propertyId, outcome: 'succeeded' });
    expect(await (await POST(req(base))).json()).toMatchObject({ propertyId, previouslyCreated: true });
    expect(await (await POST(req({ ...base, attemptId: id2 }))).json()).toMatchObject({ propertyId, attemptId: id1, previouslyCreated: true });
    expect((await POST(req({ ...base, attemptId: id2, taxYear: '2027-28', property: { ...base.property, propertyName: '  SYNTHETIC HOUSE  ' } }))).status).toBe(409);
    expect(fetch).toHaveBeenCalledOnce();
    expect((await POST(req({ ...base, property: { ...base.property, propertyName: 'Changed' } }))).status).toBe(409);
  });

  it('fails closed without the table and does not expose database error details', async () => {
    failInsert = true;
    const response = await POST(req(base));
    expect(response.status).toBe(500);
    expect(JSON.stringify(await response.json())).not.toContain('SECRET');
    expect(fetch).not.toHaveBeenCalled();
  });

  it('fails closed when history is unavailable', async () => {
    mocks.query.mockRejectedValueOnce(new Error('missing schema SECRET'));
    const response = await GET(history());
    expect(response.status).toBe(500);
    expect(JSON.stringify(await response.json())).not.toContain('SECRET');
    expect(fetch).not.toHaveBeenCalled();
  });

  it('does not send if the guard is lost before the HMRC request', async () => {
    failGuardCheck = true;
    const response = await POST(req(base));
    expect(await response.json()).toMatchObject({ outcome: 'unknown' });
    expect(rows[0].outcome).toBe('pending');
    expect(fetch).not.toHaveBeenCalled();
  });

  it('rejects invalid attempts, untrusted extra fields and unauthenticated access before an HMRC call', async () => {
    expect((await POST(req({ ...base, attemptId: '../x' }))).status).toBe(400);
    expect((await POST(req({ ...base, headers: { Authorization: 'Bearer fake' } }))).status).toBe(400);
    expect((await GET(new NextRequest(`http://localhost/api/test?businessId=${businessId}&businessId=${businessId}`))).status).toBe(400);
    mocks.auth.mockResolvedValueOnce(null);
    expect((await GET(history())).status).toBe(401);
    mocks.auth.mockResolvedValueOnce(null);
    expect((await PATCH(patch())).status).toBe(401);
    expect(fetch).not.toHaveBeenCalled();
  });

  it('persists no token, NINO or header values in the attempt', async () => {
    vi.mocked(fetch).mockResolvedValueOnce(Response.json({ propertyId }));
    await POST(req(base));
    const insert = connections[0].query.mock.calls.find(([sql]) => sql.includes('INSERT INTO public.record_foreign_property_creations'));
    expect(insert).toBeDefined();
    expect(JSON.stringify(insert)).not.toContain('SECRET');
    expect(JSON.stringify(insert)).not.toContain(base.nino);
    expect(JSON.stringify(insert)).not.toContain('Authorization');
    expect(JSON.parse(String(insert?.[1]?.[5]))).toEqual(base.property);
  });

  it.each([408, 503])('retains %s as unknown and blocks another year and UUID', async (status) => {
    vi.mocked(fetch).mockResolvedValueOnce(Response.json({ code: 'SERVER_ERROR', message: 'Unavailable' }, { status }));
    const response = await POST(req(base));
    expect(response.status).toBe(status);
    expect(await response.json()).toMatchObject({ outcome: 'unknown', details: { code: 'SERVER_ERROR' } });
    expect(rows[0].outcome).toBe('unknown');
    expect((await POST(req({ ...base, attemptId: id2, taxYear: '2027-28' }))).status).toBe(409);
    expect(fetch).toHaveBeenCalledOnce();
  });

  it.each([302, 304, 201, 200])('records an unexpected %s response as unknown', async (status) => {
    vi.mocked(fetch).mockResolvedValueOnce(status === 200 || status === 201 ? Response.json({ propertyId: 'invalid' }, { status }) : new Response(null, { status }));
    const response = await POST(req(base));
    expect(response.status).toBe(502);
    expect(await response.json()).toMatchObject({ outcome: 'unknown' });
    expect(rows[0].outcome).toBe('unknown');
  });

  it('keeps transport failures pending and never retries the same attempt', async () => {
    vi.mocked(fetch).mockRejectedValueOnce(new Error('SECRET'));
    const response = await POST(req(base));
    expect(await response.json()).toMatchObject({ outcome: 'unknown' });
    expect(rows[0].outcome).toBe('pending');
    expect((await POST(req(base))).status).toBe(409);
    expect(fetch).toHaveBeenCalledOnce();
  });

  it('preserves a definite duplicate-name error and records failure', async () => {
    vi.mocked(fetch).mockResolvedValueOnce(Response.json({ code: 'RULE_DUPLICATE_PROPERTY_NAME', message: 'Duplicate property' }, { status: 400 }));
    const response = await POST(req(base));
    expect(response.status).toBe(400);
    expect(await response.json()).toMatchObject({ details: { code: 'RULE_DUPLICATE_PROPERTY_NAME' } });
    expect(rows[0].outcome).toBe('failed');
  });

  it('preserves 401 and marks HMRC authorization required', async () => {
    vi.mocked(fetch).mockResolvedValueOnce(Response.json({ code: 'UNAUTHORIZED', message: 'Unauthorized' }, { status: 401 }));
    expect((await POST(req(base))).status).toBe(401);
    expect(rows[0].outcome).toBe('failed');
    expect(mocks.mark).toHaveBeenCalled();
  });

  it('blocks competing creates and reconciliation while the guard is held', async () => {
    let finish!: (response: Response) => void;
    vi.mocked(fetch).mockImplementationOnce(() => new Promise((resolve) => { finish = resolve; }));
    const first = POST(req(base));
    await vi.waitFor(() => expect(finish).toBeDefined());
    expect((await POST(req({ ...base, attemptId: id2, taxYear: '2027-28' }))).status).toBe(409);
    expect((await PATCH(patch())).status).toBe(409);
    finish(Response.json({ propertyId }));
    expect((await first).status).toBe(200);
    expect(fetch).toHaveBeenCalledOnce();
  });

  it('aborts on guard loss and retains an unresolved record', async () => {
    vi.mocked(fetch).mockImplementationOnce(async (_url, init) => {
      connections[1].emit('error', new Error('SECRET'));
      expect(init?.signal?.aborted).toBe(true);
      throw new Error('SECRET');
    });
    const response = await POST(req(base));
    expect(await response.json()).toMatchObject({ outcome: 'unknown' });
    expect(rows[0].outcome).toBe('pending');
    expect(connections[1].release).toHaveBeenCalledWith(true);
    expect(JSON.stringify(vi.mocked(console.error).mock.calls)).not.toContain('SECRET');
  });

  it('keeps pending if final evidence cannot be saved', async () => {
    vi.mocked(fetch).mockImplementationOnce(async () => { failUpdate = true; return Response.json({ propertyId }); });
    expect(await (await POST(req(base))).json()).toMatchObject({ outcome: 'unknown' });
    expect(rows[0].outcome).toBe('pending');
  });

  it('requires an owner, explanation, confirmation, age and a one-time decision', async () => {
    vi.mocked(fetch).mockRejectedValueOnce(new Error('offline'));
    await POST(req(base));
    expect((await PATCH(req({ businessId, attemptId: id1, decision: 'not-received', note: '', confirmed: true }, 'PATCH'))).status).toBe(400);
    expect((await PATCH(req({ businessId, attemptId: id1, decision: 'not-received', note: 'checked', confirmed: false }, 'PATCH'))).status).toBe(400);
    expect((await PATCH(req({ businessId, attemptId: id1, decision: 'not-received', note: 'AA123456A', confirmed: true }, 'PATCH'))).status).toBe(400);
    expect((await PATCH(req({ businessId, attemptId: id1, decision: 'not-received', note: 'Bearer credential', confirmed: true }, 'PATCH'))).status).toBe(400);
    mocks.auth.mockResolvedValueOnce({ id: '2' });
    expect((await PATCH(patch())).status).toBe(404);
    mocks.auth.mockResolvedValueOnce({ id: '2' });
    expect((await (await GET(history())).json()).attempts).toEqual([]);
    expect(mocks.query.mock.calls.at(-1)?.[0]).toContain("c.user_id = $1");
    expect((await PATCH(patch())).status).toBe(409);
    rows[0].old = true;
    expect((await PATCH(patch())).status).toBe(200);
    expect(rows[0]).toMatchObject({ outcome: 'pending', decision: 'not-received' });
    expect((await PATCH(patch())).status).toBe(409);
    vi.mocked(fetch).mockResolvedValueOnce(Response.json({ propertyId }));
    expect((await POST(req({ ...base, attemptId: id2 }))).status).toBe(200);
  });

  it('treats a received decision as an assertion and blocks an identical new attempt', async () => {
    vi.mocked(fetch).mockResolvedValueOnce(Response.json({ code: 'SERVER_ERROR' }, { status: 503 }));
    await POST(req(base));
    expect((await PATCH(patch('received'))).status).toBe(200);
    const response = await POST(req({ ...base, attemptId: id2 }));
    expect(response.status).toBe(409);
    expect((await response.json()).error).toContain('marked received by you');
    expect((await POST(req({ ...base, attemptId: id2, taxYear: '2027-28', property: { ...base.property, propertyName: '  SYNTHETIC HOUSE  ' } }))).status).toBe(409);
    expect(rows[0].outcome).toBe('unknown');
    expect(fetch).toHaveBeenCalledOnce();
  });
});
