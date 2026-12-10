import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { GET, POST } from "@/app/api/records/accounting-type/route";

const mocks = vi.hoisted(() => {
  const query = vi.fn();
  return { query, auth: vi.fn(), token: vi.fn(), connect: vi.fn(async () => ({ query, release: vi.fn(), on: vi.fn(), removeListener: vi.fn() })) };
});
vi.mock("@/lib/db", () => ({ pool: { query: mocks.query, connect: mocks.connect } }));
vi.mock("@/lib/appUser", () => ({ getAuthenticatedAppUser: mocks.auth }));
vi.mock("@/lib/hmrcTokens", () => ({ getCurrentHmrcAccessToken: mocks.token, markCurrentHmrcAuthorizationRequired: vi.fn() }));
vi.mock("@/app/api/utils/buildFraudPreventionHeaders", () => ({ buildFraudPreventionHeaders: vi.fn().mockResolvedValue({ "Gov-Client-Connection-Method": "WEB_APP_VIA_SERVER" }) }));

const id = "22222222-2222-4222-8222-222222222222";
const base = { nino: "AA123456A", businessId: "XAIS12345678910", taxYear: "2025-26", clientData: {} };
function req(body: unknown) { return new NextRequest("http://localhost/api/records/accounting-type", { method: "POST", body: JSON.stringify(body) }); }

beforeEach(() => {
  mocks.auth.mockReset().mockResolvedValue({ id: "123" });
  mocks.token.mockReset().mockResolvedValue({ ok: true, accessToken: "secret" });
  mocks.query.mockReset().mockImplementation(async (sql: string) => {
    if (sql.includes("SELECT id::text AS id FROM public.record_businesses")) return { rows: [{ id: "owned" }] };
    if (sql.includes("pg_try_advisory_xact_lock")) return { rows: [{ acquired: true }] };
    if (sql.includes("INSERT INTO public.record_accounting_type_submissions")) return { rows: [{ id }] };
    if (sql.includes("jsonb_set")) return { rows: [{ id }] };
    return { rows: [] };
  });
  vi.stubGlobal("fetch", vi.fn());
});

describe("Sandbox accounting type", () => {
  it("retrieves a validated v2 stateful accounting type for an owned business", async () => {
    vi.mocked(fetch).mockResolvedValueOnce(Response.json({ accountingType: "CASH" }));
    const response = await POST(req({ ...base, action: "retrieve" }));
    expect(await response.json()).toEqual({ accountingType: "CASH" });
    const [url, options] = vi.mocked(fetch).mock.calls[0];
    expect(url).toBe("https://test-api.service.hmrc.gov.uk/individuals/business/details/AA123456A/XAIS12345678910/2025-26/accounting-type");
    expect(new Headers(options?.headers).get("Accept")).toBe("application/vnd.hmrc.2.0+json");
    expect(new Headers(options?.headers).get("Gov-Test-Scenario")).toBe("STATEFUL");
    mocks.query.mockResolvedValueOnce({ rows: [] });
    expect((await POST(req({ ...base, action: "retrieve" }))).status).toBe(404);
  });
  it("writes a durable snapshot before the confirmed 204 update", async () => {
    vi.mocked(fetch).mockResolvedValueOnce(new Response(null, { status: 204 }));
    const response = await POST(req({ ...base, action: "update", submissionId: id, accountingType: "ACCRUAL", note: "reviewed", confirm: true }));
    expect(await response.json()).toEqual({ success: true, submissionId: id });
    const [url, options] = vi.mocked(fetch).mock.calls[0];
    expect(String(url)).toContain("/accounting-type");
    expect(options?.method).toBe("PUT");
    expect(JSON.parse(String(options?.body))).toEqual({ accountingType: "ACCRUAL" });
    expect(mocks.query.mock.calls.findIndex(([sql]) => sql.includes("INSERT INTO public.record_accounting_type_submissions")))
      .toBeLessThan(mocks.query.mock.calls.findIndex(([sql]) => sql.includes("SET outcome = $1")));
  });
  it("blocks unconfirmed and unresolved updates, and records uncertain transport outcomes", async () => {
    const input = { ...base, action: "update", submissionId: id, accountingType: "CASH", note: "reviewed", confirm: true };
    expect((await POST(req({ ...input, confirm: false }))).status).toBe(400);
    const normal = mocks.query.getMockImplementation()!;
    mocks.query.mockImplementation(async (sql: string, values: unknown[]) => sql.includes("UNION ALL") ? { rows: [{ id }] } : normal(sql, values));
    expect((await POST(req(input))).status).toBe(409);
    expect(fetch).not.toHaveBeenCalled();
    mocks.query.mockImplementation(normal);
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    vi.mocked(fetch).mockRejectedValueOnce(new Error("secret"));
    expect((await POST(req(input))).status).toBe(502);
    expect(mocks.query.mock.calls.some(([sql]) => sql.includes("SET outcome = 'unknown'"))).toBe(true);
    vi.restoreAllMocks();
  });
  it("only reconciles an owned unresolved submission with explicit confirmation", async () => {
    const input = { ...base, action: "reconcile", submissionId: id, decision: "received", note: "checked", confirm: true };
    expect((await POST(req({ ...input, confirm: false }))).status).toBe(400);
    expect((await POST(req(input))).status).toBe(200);
    expect(mocks.query.mock.calls.find(([sql]) => sql.includes("jsonb_set"))![1]).toEqual([
      expect.stringContaining('"decision":"received"'), id, "123", "owned", "2025-26",
    ]);
  });
  it("preserves documented HMRC 4xx responses and treats 5xx update outcomes as uncertain", async () => {
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    const input = { ...base, action: "update", submissionId: id, accountingType: "CASH", note: "reviewed", confirm: true };
    vi.mocked(fetch).mockResolvedValueOnce(Response.json({ code: "RULE_OUTSIDE_AMENDMENT_WINDOW", message: "Outside amendment window" }, { status: 400 }));
    const failed = await POST(req(input));
    expect(failed.status).toBe(400);
    expect(mocks.query.mock.calls.some(([sql, values]) => sql.includes("SET outcome = $1") && values[0] === "failed")).toBe(true);
    vi.mocked(fetch).mockResolvedValueOnce(Response.json({ code: "SERVER_ERROR", message: "Unavailable" }, { status: 500 }));
    const unknown = await POST(req(input));
    expect(unknown.status).toBe(500);
    expect(await unknown.json()).toMatchObject({ submissionId: id, outcome: "unknown", details: { code: "SERVER_ERROR" } });
    expect(mocks.query.mock.calls.some(([sql, values]) => sql.includes("SET outcome = $1") && values[0] === "unknown")).toBe(true);
    vi.restoreAllMocks();
  });
  it("returns owner-scoped update history", async () => {
    const response = await GET(new NextRequest("http://localhost/api/records/accounting-type?businessId=XAIS12345678910&taxYear=2025-26"));
    expect(await response.json()).toEqual({ submissions: [] });
    expect(mocks.query).toHaveBeenCalledWith(expect.stringContaining("s.user_id = $1"), ["123", base.businessId, base.taxYear]);
  });
});
