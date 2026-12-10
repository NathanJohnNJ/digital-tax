import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { POST as preview } from "@/app/api/records/quarterly-preview/route";
import { POST as submit } from "@/app/api/records/quarterly-submit/route";
import { POST as history } from "@/app/api/hmrc/userRestrictedAuth/propertyQuarterlyHistory/route";

const mocks = vi.hoisted(() => {
  const query = vi.fn();
  return { query, auth: vi.fn(), token: vi.fn(), connect: vi.fn(async () => ({
    query, release: vi.fn(), on: vi.fn(), removeListener: vi.fn(),
  })) };
});
vi.mock("@/lib/db", () => ({ pool: { query: mocks.query, connect: mocks.connect } }));
vi.mock("@/lib/appUser", () => ({ getAuthenticatedAppUser: mocks.auth }));
vi.mock("@/lib/hmrcTokens", () => ({ getCurrentHmrcAccessToken: mocks.token, markCurrentHmrcAuthorizationRequired: vi.fn() }));
vi.mock("@/app/api/utils/buildFraudPreventionHeaders", () => ({ buildFraudPreventionHeaders: vi.fn().mockResolvedValue({ "Gov-Client-Connection-Method": "WEB_APP_VIA_SERVER" }) }));

const propertyId = "8e8b8450-dc1b-4360-8109-7067337b42cb";
const submissionId = "22222222-2222-4222-8222-222222222222";
const base = { nino: "AA123456A", businessId: "XAIS12345678910", businessType: "foreign-property", taxYear: "2026-27", fromDate: "2026-04-06", toDate: "2026-07-05", extras: [] };
const rows = [{ recordBusinessId: "record-business", recordType: "income", category: "rentIncome", recordCount: "1", amountGbp: "100.25", recordVersions: "id:1", foreignPropertyId: propertyId, foreignPropertyCountryCode: "FRA", records: [{ id: "id", version: 1 }] }];
function req(body: unknown) {
  return new NextRequest("http://localhost/api/test", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
}
const details = { foreignPropertyDetails: [{ propertyId, propertyName: "House", countryCode: "FRA", submittedOn: "2026-05-01T00:00:00Z" }] };
const { nino: _nino, ...previewInput } = base;

beforeEach(() => {
  mocks.auth.mockReset().mockResolvedValue({ id: "123" });
  mocks.token.mockReset().mockResolvedValue({ ok: true, accessToken: "secret" });
  mocks.query.mockReset().mockImplementation(async (sql: string) => {
    if (sql.includes("pg_try_advisory_xact_lock")) return { rows: [{ acquired: true }] };
    if (sql.includes("LEFT JOIN public.digital_records")) return { rows };
    if (sql.includes("SELECT id FROM public.record_businesses")) return { rows: [{ id: "record-business" }] };
    if (sql.includes("INSERT INTO public.record_submission_snapshots")) return { rows: [{ id: submissionId }] };
    return { rows: [] };
  });
  vi.stubGlobal("fetch", vi.fn());
});

describe("property quarterly journey", () => {
  it("reviews then snapshots exact property records and submits verified foreign IDs to Sandbox", async () => {
    const reviewed = await preview(req(previewInput));
    expect(reviewed.status).toBe(200);
    const result = await reviewed.json();
    expect(result.cumulativePayload).toEqual({ fromDate: base.fromDate, toDate: base.toDate, foreignProperty: [{ propertyId, income: { rentIncome: { rentAmount: 100.25 } } }] });
    expect(mocks.query.mock.calls[0][1]).toEqual(["123", base.businessId, base.fromDate, base.toDate, base.businessType]);
    vi.mocked(fetch).mockResolvedValueOnce(Response.json(details)).mockResolvedValueOnce(new Response(null, { status: 204 }));
    const sent = await submit(req({ ...base, fingerprint: result.fingerprint, submissionId, confirm: true, clientData: {} }));
    expect(sent.status).toBe(200);
    expect(await sent.json()).toMatchObject({ success: true, submissionId });
    expect(String(vi.mocked(fetch).mock.calls[0][0])).toContain(`/foreign/${base.nino}/${base.businessId}/details/2026-27`);
    const [url, options] = vi.mocked(fetch).mock.calls[1];
    expect(url).toBe(`https://test-api.service.hmrc.gov.uk/individuals/business/property/foreign/${base.nino}/${base.businessId}/cumulative/2026-27`);
    expect(options?.method).toBe("PUT");
    expect(options?.headers).toMatchObject({ Accept: "application/vnd.hmrc.6.0+json" });
    expect(JSON.parse(String(options?.body))).toEqual(result.cumulativePayload);
    const snapshot = mocks.query.mock.calls.find(([sql]) => sql.includes("INSERT INTO public.record_submission_snapshots"));
    expect(JSON.parse(snapshot![1][6])).toEqual(result.cumulativePayload);
    expect(JSON.parse(snapshot![1][7]).propertySupplementaryValues).toEqual([]);
    expect(mocks.query.mock.calls.find(([sql]) => sql.includes("INSERT INTO public.record_submission_items"))![1]).toEqual([submissionId, "123", "record-business", base.fromDate, base.toDate]);
  });

  it("rejects unverified IDs or country mismatches before creating a submission", async () => {
    const reviewed = await (await preview(req(previewInput))).json();
    vi.mocked(fetch).mockResolvedValueOnce(Response.json({ foreignPropertyDetails: [{ ...details.foreignPropertyDetails[0], countryCode: "ESP" }] }));
    const response = await submit(req({ ...base, fingerprint: reviewed.fingerprint, submissionId, confirm: true, clientData: {} }));
    expect(response.status).toBe(409);
    expect((await response.json()).error).toContain("does not match");
    expect(fetch).toHaveBeenCalledOnce();
    expect(mocks.query.mock.calls.some(([sql]) => sql.includes("INSERT INTO public.record_submission_snapshots"))).toBe(false);
  });

  it("rejects an ID belonging to no property in the HMRC list before the write", async () => {
    const reviewed = await (await preview(req(previewInput))).json();
    vi.mocked(fetch).mockResolvedValueOnce(Response.json({ foreignPropertyDetails: [{ ...details.foreignPropertyDetails[0], propertyId: "99999999-9999-4999-8999-999999999999" }] }));
    const response = await submit(req({ ...base, fingerprint: reviewed.fingerprint, submissionId, confirm: true, clientData: {} }));
    expect(response.status).toBe(409);
    expect(fetch).toHaveBeenCalledOnce();
    expect(mocks.query.mock.calls.some(([sql]) => sql.includes("INSERT INTO public.record_submission_snapshots"))).toBe(false);
  });

  it("fails closed on duplicate HMRC property IDs before snapshotting", async () => {
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    const reviewed = await (await preview(req(previewInput))).json();
    vi.mocked(fetch).mockResolvedValueOnce(Response.json({ foreignPropertyDetails: [details.foreignPropertyDetails[0], { ...details.foreignPropertyDetails[0], propertyId: propertyId.toUpperCase() }] }));
    const response = await submit(req({ ...base, fingerprint: reviewed.fingerprint, submissionId, confirm: true, clientData: {} }));
    expect(response.status).toBe(502);
    expect(fetch).toHaveBeenCalledOnce();
    expect(mocks.query.mock.calls.some(([sql]) => sql.includes("INSERT INTO public.record_submission_snapshots"))).toBe(false);
    vi.restoreAllMocks();
  });

  it("preserves an HMRC property-ID mismatch after snapshotting as a failed write", async () => {
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    const reviewed = await (await preview(req(previewInput))).json();
    vi.mocked(fetch).mockResolvedValueOnce(Response.json(details))
      .mockResolvedValueOnce(Response.json({ code: "RULE_PROPERTY_ID_MISMATCH", message: "ID mismatch" }, { status: 400 }));
    const response = await submit(req({ ...base, fingerprint: reviewed.fingerprint, submissionId, confirm: true, clientData: {} }));
    expect(response.status).toBe(400);
    expect(await response.json()).toMatchObject({ submissionId, details: { code: "RULE_PROPERTY_ID_MISMATCH" } });
    expect(mocks.query.mock.calls.some(([sql, values]) => sql.includes("SET outcome = $3") && values[2] === "failed")).toBe(true);
    expect(fetch).toHaveBeenCalledTimes(2);
    vi.restoreAllMocks();
  });

  it("requires ownership, explicit confirmation and an unchanged preview", async () => {
    expect((await submit(req({ ...base, fingerprint: "a".repeat(64), submissionId, clientData: {} }))).status).toBe(400);
    mocks.auth.mockResolvedValueOnce(null);
    expect((await preview(req(previewInput))).status).toBe(401);
    const reviewed = await (await preview(req(previewInput))).json();
    vi.mocked(fetch).mockResolvedValueOnce(Response.json(details));
    const changed = await submit(req({ ...base, fingerprint: reviewed.fingerprint, extras: [{ group: propertyId, note: "prior", broughtForward: "1" }], submissionId, confirm: true, clientData: {} }));
    expect(changed.status).toBe(409);
    expect(fetch).toHaveBeenCalledOnce();
  });

  it("retrieves a validated v6 cumulative summary and preserves HMRC error status", async () => {
    const { fromDate, toDate, extras, ...input } = base;
    vi.mocked(fetch).mockResolvedValueOnce(Response.json({ submittedOn: "2026-07-07T10:59:47Z", fromDate, toDate, foreignProperty: [{ propertyId }] }));
    const response = await history(req({ ...input, clientData: {} }));
    expect(response.status).toBe(200);
    expect(new Headers(vi.mocked(fetch).mock.calls[0][1]?.headers).get("Accept")).toBe("application/vnd.hmrc.6.0+json");
    expect(String(vi.mocked(fetch).mock.calls[0][0])).toContain(`/foreign/${base.nino}/${base.businessId}/cumulative/2026-27`);
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    vi.mocked(fetch).mockResolvedValueOnce(Response.json({ code: "MATCHING_RESOURCE_NOT_FOUND", message: "Not found" }, { status: 404 }));
    expect((await history(req({ ...input, clientData: {} }))).status).toBe(404);
    vi.restoreAllMocks();
  });
});
