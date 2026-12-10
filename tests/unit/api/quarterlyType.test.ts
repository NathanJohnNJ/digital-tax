import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { GET, POST } from "@/app/api/records/quarterly-type/route";
import { getFromDate } from "@/app/api/utils/ukTaxYear";

const mocks = vi.hoisted(() => {
  const query = vi.fn();
  return { query, auth: vi.fn(), token: vi.fn(), connect: vi.fn(async () => ({ query, release: vi.fn(), on: vi.fn(), removeListener: vi.fn() })) };
});
vi.mock("@/lib/db", () => ({ pool: { query: mocks.query, connect: mocks.connect } }));
vi.mock("@/lib/appUser", () => ({ getAuthenticatedAppUser: mocks.auth }));
vi.mock("@/lib/hmrcTokens", () => ({ getCurrentHmrcAccessToken: mocks.token, markCurrentHmrcAuthorizationRequired: vi.fn() }));
vi.mock("@/app/api/utils/buildFraudPreventionHeaders", () => ({ buildFraudPreventionHeaders: vi.fn().mockResolvedValue({ "Gov-Client-Connection-Method": "WEB_APP_VIA_SERVER" }) }));

const id = "22222222-2222-4222-8222-222222222222";
const start = Number(getFromDate().slice(0, 4));
const taxYear = `${start}-${String(start + 1).slice(-2)}`;
const base = { nino: "AA123456A", businessId: "XAIS12345678910", taxYear, clientData: {} };
function req(body: unknown) { return new NextRequest("http://localhost/api/records/quarterly-type", { method: "POST", body: JSON.stringify(body) }); }
beforeEach(() => {
  mocks.auth.mockReset().mockResolvedValue({ id: "123" });
  mocks.token.mockReset().mockResolvedValue({ ok: true, accessToken: "secret" });
  mocks.query.mockReset().mockImplementation(async (sql: string) => {
    if (sql.includes("FROM public.record_businesses WHERE")) return { rows: [{ id: "owned", businessType: "self-employment" }] };
    if (sql.includes("pg_try_advisory_xact_lock")) return { rows: [{ acquired: true }] };
    if (sql.includes("INSERT INTO public.record_quarterly_type_submissions") || sql.includes("jsonb_set")) return { rows: [{ id }] };
    return { rows: [] };
  });
  vi.stubGlobal("fetch", vi.fn());
});
describe("Sandbox quarterly period election", () => {
  it("retrieves only a matching owned business's latest documented choice", async () => {
    vi.mocked(fetch).mockResolvedValueOnce(Response.json({ businessId: base.businessId, typeOfBusiness: "self-employment", quarterlyTypeChoice: { quarterlyPeriodType: "calendar", taxYearOfChoice: taxYear } }));
    const response = await POST(req({ ...base, action: "retrieve" }));
    expect(await response.json()).toEqual({ quarterlyTypeChoice: { quarterlyPeriodType: "calendar", taxYearOfChoice: taxYear } });
    expect(new Headers(vi.mocked(fetch).mock.calls[0][1]?.headers).get("Gov-Test-Scenario")).toBe("STATEFUL");
    vi.mocked(fetch).mockResolvedValueOnce(Response.json({ businessId: "XBIS00000000000", typeOfBusiness: "self-employment" }));
    expect((await POST(req({ ...base, action: "retrieve" }))).status).toBe(502);
  });
  it("persists evidence then PUTs the explicit choice using v2", async () => {
    vi.mocked(fetch).mockResolvedValueOnce(new Response(null, { status: 204 }));
    const response = await POST(req({ ...base, action: "update", submissionId: id, quarterlyType: "calendar", note: "31 March accounts", confirm: true }));
    expect(await response.json()).toEqual({ success: true, submissionId: id });
    const [url, options] = vi.mocked(fetch).mock.calls[0];
    expect(url).toBe(`https://test-api.service.hmrc.gov.uk/individuals/business/details/${base.nino}/${base.businessId}/${taxYear}`);
    expect(options?.method).toBe("PUT");
    expect(new Headers(options?.headers).get("Accept")).toBe("application/vnd.hmrc.2.0+json");
    expect(JSON.parse(String(options?.body))).toEqual({ quarterlyPeriodType: "calendar" });
    expect(mocks.query.mock.calls.findIndex(([sql]) => sql.includes("INSERT INTO public.record_quarterly_type_submissions")))
      .toBeLessThan(mocks.query.mock.calls.findIndex(([sql]) => sql.includes("SET outcome = $1")));
  });
  it("rejects non-current years and unresolved outcomes before calling HMRC", async () => {
    const input = { ...base, action: "update", submissionId: id, quarterlyType: "calendar", note: "checked", confirm: true };
    expect((await POST(req({ ...input, taxYear: "2020-21" }))).status).toBe(400);
    expect((await POST(req({ ...input, confirm: false }))).status).toBe(400);
    const normal = mocks.query.getMockImplementation()!;
    mocks.query.mockImplementation(async (sql: string, values: unknown[]) => sql.includes("UNION ALL") ? { rows: [{ id }] } : normal(sql, values));
    expect((await POST(req(input))).status).toBe(409);
    expect(fetch).not.toHaveBeenCalled();
  });
  it("records transport and 408 responses as unknown", async () => {
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    const input = { ...base, action: "update", submissionId: id, quarterlyType: "calendar", note: "checked", confirm: true };
    vi.mocked(fetch).mockRejectedValueOnce(new Error("secret"));
    expect((await POST(req(input))).status).toBe(502);
    expect(mocks.query.mock.calls.some(([sql]) => sql.includes("SET outcome = 'unknown'"))).toBe(true);
    vi.mocked(fetch).mockResolvedValueOnce(Response.json({ code: "TIMEOUT" }, { status: 408 }));
    expect((await POST(req(input))).status).toBe(408);
    expect(mocks.query.mock.calls.some(([sql, values]) => sql.includes("SET outcome = $1") && values[0] === "unknown")).toBe(true);
    vi.restoreAllMocks();
  });
  it("records an explicit reconciliation and lists owner-scoped history", async () => {
    expect((await POST(req({ ...base, action: "reconcile", submissionId: id, decision: "received", note: "checked", confirm: true }))).status).toBe(200);
    const response = await GET(new NextRequest(`http://localhost/api/records/quarterly-type?businessId=${base.businessId}&taxYear=${taxYear}`));
    expect(await response.json()).toEqual({ submissions: [] });
  });
});
