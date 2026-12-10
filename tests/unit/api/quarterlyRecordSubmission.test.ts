import { NextRequest } from "next/server";
import { createHash } from "node:crypto";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { POST } from "@/app/api/records/quarterly-submit/route";
import { getAuthenticatedAppUser } from "@/lib/appUser";
import { getCurrentHmrcAccessToken } from "@/lib/hmrcTokens";
import { mapSelfEmploymentQuarterlyRecords, parseQuarterlyAdjustments } from "@/lib/selfEmploymentQuarterlyRecords";

const mocks = vi.hoisted(() => {
  const query = vi.fn();
  const release = vi.fn();
  const on = vi.fn();
  const removeListener = vi.fn();
  return { query, release, on, connect: vi.fn(async () => ({ query, release, on, removeListener })) };
});
vi.mock("@/lib/db", () => ({ pool: { connect: mocks.connect } }));
vi.mock("@/lib/appUser", () => ({ getAuthenticatedAppUser: vi.fn() }));
vi.mock("@/lib/hmrcTokens", () => ({
  getCurrentHmrcAccessToken: vi.fn(),
  markCurrentHmrcAuthorizationRequired: vi.fn(),
}));
vi.mock("@/app/api/utils/buildFraudPreventionHeaders", () => ({
  buildFraudPreventionHeaders: vi.fn().mockResolvedValue({ "Gov-Client-Connection-Method": "WEB_APP_VIA_SERVER" }),
}));

const submissionId = "22222222-2222-4222-8222-222222222222";
const recordBusinessId = "11111111-1111-4111-8111-111111111111";
const businessId = "XAIS12345678910";
const fromDate = "2025-04-06";
const toDate = "2025-07-05";
const rows = [
  { recordBusinessId, recordType: "income", category: "turnover", recordCount: "1", amountGbp: "100.25", recordVersions: "id:1" },
  { recordBusinessId, recordType: "expense", category: "adminCosts", recordCount: "1", amountGbp: "20.50", recordVersions: "id2:2" },
];
const mapped = mapSelfEmploymentQuarterlyRecords(recordBusinessId, fromDate, toDate, rows);
if (!mapped.ok) throw new Error("Invalid test fixture");

function request(overrides: Record<string, unknown> = {}) {
  return new NextRequest("http://localhost/api/records/quarterly-submit", {
    method: "POST",
    body: JSON.stringify({
      submissionId, fingerprint: mapped.ok ? mapped.fingerprint : "", nino: "AA123456A",
      businessId, taxYear: "2025-26", fromDate, toDate, clientData: {}, confirm: true, ...overrides,
    }),
  });
}

describe("audited self-employment record submission", () => {
  beforeEach(() => {
    vi.mocked(getAuthenticatedAppUser).mockResolvedValue({ id: "123" });
    vi.mocked(getCurrentHmrcAccessToken).mockResolvedValue({ ok: true, accessToken: "private-token" });
    mocks.connect.mockClear();
    mocks.release.mockClear();
    mocks.on.mockClear();
    mocks.query.mockReset().mockImplementation(async (sql: string) => {
      if (sql.includes("pg_try_advisory_xact_lock")) return { rows: [{ acquired: true }] };
      if (sql.includes("FROM public.record_businesses b")) return { rows };
      if (sql.includes("INSERT INTO public.record_submission_snapshots")) return { rows: [{ id: submissionId }] };
      return { rows: [] };
    });
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response(null, { status: 204 })));
  });

  it("snapshots the exact record versions before sending the reviewed payload to Sandbox", async () => {
    const response = await POST(request());
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ success: true, submissionId });
    const calls = mocks.query.mock.calls;
    expect(calls.some(([sql]) => sql === "BEGIN ISOLATION LEVEL REPEATABLE READ")).toBe(true);
    const snapshot = calls.find(([sql]) => sql.includes("INSERT INTO public.record_submission_snapshots"));
    expect(JSON.parse(snapshot![1][6])).toEqual(mapped.payload);
    const items = calls.find(([sql]) => sql.includes("INSERT INTO public.record_submission_items"));
    expect(items![0]).toContain("to_jsonb(r)");
    expect(items![1]).toEqual([submissionId, "123", recordBusinessId, fromDate, toDate]);
    expect(calls.findIndex(([sql]) => sql === "COMMIT")).toBeLessThan(calls.findIndex(([sql]) => sql.includes("SET outcome = 'succeeded'")));
    const [url, options] = vi.mocked(fetch).mock.calls[0];
    expect(url).toBe(`https://test-api.service.hmrc.gov.uk/individuals/business/self-employment/AA123456A/${businessId}/cumulative/2025-26`);
    expect(options?.method).toBe("PUT");
    expect(options?.headers).toMatchObject({ Accept: "application/vnd.hmrc.5.0+json", Authorization: "Bearer private-token" });
    expect(JSON.parse(String(options?.body))).toEqual(mapped.payload);
    expect(calls.at(-1)?.[0]).toBe("ROLLBACK");
    expect(mocks.release).toHaveBeenCalledTimes(2);
  });

  it("rejects a stale preview without taking a snapshot or calling HMRC", async () => {
    const response = await POST(request({ fingerprint: "a".repeat(64) }));
    expect(response.status).toBe(409);
    expect((await response.json()).error).toContain("changed since review");
    expect(fetch).not.toHaveBeenCalled();
    expect(mocks.query.mock.calls.some(([sql]) => sql.includes("INSERT INTO public.record_submission_snapshots"))).toBe(false);
    expect(mocks.query.mock.calls.some(([sql]) => sql === "ROLLBACK")).toBe(true);
  });

  it("snapshots explained adjustment lines and rejects a tampered review", async () => {
    const raw = [{ section: "expense", category: "adminCosts", amount: "-1.25", explanation: "Private share" }];
    const parsed = parseQuarterlyAdjustments(raw, 2025);
    if (!parsed.ok) throw new Error(parsed.error);
    const reviewed = mapSelfEmploymentQuarterlyRecords(recordBusinessId, fromDate, toDate, rows, { startYear: 2025, adjustments: parsed.adjustments });
    if (!reviewed.ok) throw new Error(reviewed.error);
    expect((await POST(request({ fingerprint: reviewed.fingerprint, adjustments: [{ ...raw[0], explanation: "changed" }] }))).status).toBe(409);
    expect(fetch).not.toHaveBeenCalled();
    const response = await POST(request({ fingerprint: reviewed.fingerprint, adjustments: raw }));
    expect(response.status).toBe(200);
    const snapshot = mocks.query.mock.calls.find(([sql]) => sql.includes("INSERT INTO public.record_submission_snapshots"));
    expect(JSON.parse(snapshot![1][7]).quarterlyAdjustments).toEqual(raw);
    expect(JSON.parse(snapshot![1][6]).periodExpenses.adminCosts).toBe(19.25);
  });

  it("uses the documented historical POST and retains the returned period ID", async () => {
    const historicalRows = [{ ...rows[0], amountGbp: "100.25" }, { ...rows[1], amountGbp: "-20.50" }];
    const historical = mapSelfEmploymentQuarterlyRecords(recordBusinessId, "2023-04-06", "2023-07-05", historicalRows, { startYear: 2023, adjustments: [] });
    if (!historical.ok) throw new Error(historical.error);
    const normal = mocks.query.getMockImplementation()!;
    mocks.query.mockImplementation(async (sql: string, values: unknown[]) => sql.includes("FROM public.record_businesses b") ? { rows: historicalRows } : normal(sql, values));
    vi.mocked(fetch).mockResolvedValueOnce(Response.json({ periodId: "2023-04-06_2023-07-05" }));
    const response = await POST(request({ taxYear: "2023-24", fromDate: "2023-04-06", toDate: "2023-07-05", fingerprint: historical.fingerprint }));
    expect(response.status).toBe(200);
    const [url, options] = vi.mocked(fetch).mock.calls[0];
    expect(String(url).endsWith(`/self-employment/AA123456A/${businessId}/period`)).toBe(true);
    expect(options?.method).toBe("POST");
    const update = mocks.query.mock.calls.find(([sql]) => sql.includes("SET outcome = 'succeeded'"));
    expect(JSON.parse(update![1][4])).toEqual({ periodId: "2023-04-06_2023-07-05" });
  });

  it("uses a calendar range without substituting a standard-period start", async () => {
    const calendar = mapSelfEmploymentQuarterlyRecords(recordBusinessId, "2025-04-01", "2025-06-30", rows, { startYear: 2025, adjustments: [] });
    if (!calendar.ok) throw new Error(calendar.error);
    const response = await POST(request({ fromDate: "2025-04-01", toDate: "2025-06-30", fingerprint: calendar.fingerprint }));
    expect(response.status).toBe(200);
    expect(JSON.parse(String(vi.mocked(fetch).mock.calls[0][1]?.body)).periodDates).toEqual({ periodStartDate: "2025-04-01", periodEndDate: "2025-06-30" });
    expect(mocks.query.mock.calls.find(([sql]) => sql.includes("INSERT INTO public.record_submission_items"))![1].slice(-2)).toEqual(["2025-04-01", "2025-06-30"]);
  });

  it("blocks another update while an earlier outcome is unresolved", async () => {
    const normal = mocks.query.getMockImplementation()!;
    mocks.query.mockImplementation(async (sql: string, values: unknown[]) => {
      if (sql.includes("outcome IN ('pending', 'unknown')")) return { rows: [{ id: "existing" }] };
      return normal(sql, values);
    });
    const response = await POST(request());
    expect(response.status).toBe(409);
    expect((await response.json()).error).toContain("unknown outcome");
    expect(fetch).not.toHaveBeenCalled();
  });

  it("preserves safe HMRC errors and records a failed outcome", async () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => undefined);
    vi.mocked(fetch).mockResolvedValueOnce(Response.json({ code: "FORMAT_VALUE", message: "Invalid value" }, { status: 400 }));
    const response = await POST(request());
    expect(response.status).toBe(400);
    expect(await response.json()).toMatchObject({ submissionId, details: { code: "FORMAT_VALUE" } });
    const update = mocks.query.mock.calls.find(([sql]) => sql.includes("SET outcome = $3"));
    expect(update![1][2]).toBe("failed");
    expect(JSON.stringify(update![1])).not.toContain("private-token");
    log.mockRestore();
  });

  it("records transport failure as unknown and does not retry the HMRC request", async () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => undefined);
    vi.mocked(fetch).mockRejectedValueOnce(new Error("secret upstream data"));
    const response = await POST(request());
    expect(response.status).toBe(502);
    expect(await response.json()).toMatchObject({ submissionId, error: expect.stringContaining("unknown") });
    expect(mocks.query.mock.calls.some(([sql]) => sql.includes("SET outcome = 'unknown'"))).toBe(true);
    expect(fetch).toHaveBeenCalledOnce();
    expect(JSON.stringify(log.mock.calls)).not.toContain("secret upstream data");
    log.mockRestore();
  });

  it("does not call HMRC if the transaction guard is lost before the request", async () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const normal = mocks.query.getMockImplementation()!;
    mocks.query.mockImplementation(async (sql: string, values: unknown[]) => {
      if (sql === "SELECT 1") throw new Error("guard connection lost");
      return normal(sql, values);
    });
    const response = await POST(request());
    expect(response.status).toBe(502);
    expect(fetch).not.toHaveBeenCalled();
    expect(mocks.query.mock.calls.some(([sql]) => sql.includes("SET outcome = 'unknown'"))).toBe(true);
    log.mockRestore();
  });
  it("discards the guard connection after an emitted connection error", async () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => undefined);
    vi.mocked(fetch).mockImplementationOnce(async () => {
      const callback = mocks.on.mock.calls.find(([event]) => event === "error")?.[1] as (() => void) | undefined;
      callback?.();
      throw new Error("guard lost");
    });
    expect((await POST(request())).status).toBe(502);
    expect(mocks.release).toHaveBeenCalledWith(true);
    expect(mocks.query.mock.calls.some(([sql]) => sql.includes("SET outcome = 'unknown'"))).toBe(true);
    log.mockRestore();
  });

  it("treats a 5xx HMRC error as unknown", async () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => undefined);
    vi.mocked(fetch).mockResolvedValueOnce(Response.json({ code: "SERVER_ERROR", message: "Unavailable" }, { status: 500 }));
    const response = await POST(request());
    expect(response.status).toBe(500);
    expect((await response.json()).outcome).toBe("unknown");
    expect(mocks.query.mock.calls.find(([sql]) => sql.includes("SET outcome = $3"))![1][2]).toBe("unknown");
    log.mockRestore();
  });

  it.each([408, 503])("treats upstream %s as unknown and retains its status", async (status) => {
    const log = vi.spyOn(console, "error").mockImplementation(() => undefined);
    vi.mocked(fetch).mockResolvedValueOnce(Response.json({ code: "SERVER_ERROR", message: "Unavailable" }, { status }));
    const response = await POST(request());
    expect(response.status).toBe(status);
    expect((await response.json()).outcome).toBe("unknown");
    expect(mocks.query.mock.calls.find(([sql]) => sql.includes("SET outcome = $3"))![1][2]).toBe("unknown");
    log.mockRestore();
  });

  it.each([302, 304])("treats a terminal %s as unknown without forwarding a redirect", async (status) => {
    vi.mocked(fetch).mockResolvedValueOnce(new Response(null, { status }));
    const response = await POST(request());
    expect(response.status).toBe(502);
    expect(response.headers.get("location")).toBeNull();
    expect(mocks.query.mock.calls.find(([sql]) => sql.includes("SET outcome = 'unknown'"))![1][2]).toBe(status);
    expect(fetch).toHaveBeenCalledOnce();
  });

  it("rejects a simultaneous submission without calling HMRC", async () => {
    mocks.query.mockResolvedValueOnce({ rows: [] }).mockResolvedValueOnce({ rows: [{ acquired: false }] });
    const response = await POST(request());
    expect(response.status).toBe(409);
    expect(fetch).not.toHaveBeenCalled();
    expect(mocks.release).toHaveBeenCalledTimes(2);
  });

  it("returns an earlier matching success without resending and rejects a different request using the same ID", async () => {
    const key = createHash("sha256").update(JSON.stringify([
      "AA123456A", businessId, "2025-26", fromDate, toDate, mapped.fingerprint,
    ])).digest("hex");
    const normal = mocks.query.getMockImplementation()!;
    mocks.query.mockImplementation(async (sql: string, values: unknown[]) => {
      if (sql.includes("SELECT outcome, hmrc_response")) return { rows: [{ outcome: "succeeded", requestKey: key }] };
      return normal(sql, values);
    });
    const same = await POST(request());
    expect(await same.json()).toEqual({ success: true, submissionId, previouslySubmitted: true });
    const different = await POST(request({ nino: "BB123456B" }));
    expect(different.status).toBe(409);
    expect(fetch).not.toHaveBeenCalled();
  });

  it("does not claim success when HMRC returns an unexpected success status", async () => {
    vi.mocked(fetch).mockResolvedValueOnce(new Response(null, { status: 200 }));
    const response = await POST(request());
    expect(response.status).toBe(502);
    expect((await response.json()).error).toContain("Check whether");
    expect(mocks.query.mock.calls.some(([sql]) => sql.includes("SET outcome = 'unknown'"))).toBe(true);
  });

  it("rejects invalid input and unauthenticated callers before database access", async () => {
    vi.mocked(getAuthenticatedAppUser).mockResolvedValueOnce(null);
    expect((await POST(request())).status).toBe(401);
    expect((await POST(request({ fromDate: "2025-03-31" }))).status).toBe(400);
    expect((await POST(request({ payload: {} }))).status).toBe(400);
    expect(mocks.connect).not.toHaveBeenCalled();
    expect(fetch).not.toHaveBeenCalled();
  });
});
