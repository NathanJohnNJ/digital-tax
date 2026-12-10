import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { POST, PATCH } from "@/app/api/records/bsas-adjustments/route";
import { bsasSummaryFingerprint } from "@/app/api/utils/bsasValidation";

const mocks = vi.hoisted(() => {
  const query = vi.fn();
  return { query, auth: vi.fn(), token: vi.fn(), connect: vi.fn(async () => ({ query, release: vi.fn(), on: vi.fn(), removeListener: vi.fn() })) };
});
vi.mock("@/lib/db", () => ({ pool: { query: mocks.query, connect: mocks.connect } }));
vi.mock("@/lib/appUser", () => ({ getAuthenticatedAppUser: mocks.auth }));
vi.mock("@/lib/hmrcTokens", () => ({ getCurrentHmrcAccessToken: mocks.token, markCurrentHmrcAuthorizationRequired: vi.fn() }));
vi.mock("@/app/api/utils/buildFraudPreventionHeaders", () => ({ buildFraudPreventionHeaders: vi.fn().mockResolvedValue({ "Gov-Client-Connection-Method": "WEB_APP_VIA_SERVER" }) }));

const nino = "AA123456A";
const businessId = "XAIS12345678910";
const calculationId = "717f3a7a-db8e-11e9-8a34-2a2ae2dbcce4";
const quarterlySubmissionId = "11111111-1111-4111-8111-111111111111";
const submissionId = "22222222-2222-4222-8222-222222222222";
const quarterlyPayload = { periodDates: { periodStartDate: "2025-04-06", periodEndDate: "2026-04-05" }, periodIncome: { turnover: 100 } };
const summary = { metadata: { calculationId, nino, taxYear: "2025-26", requestedDateTime: "2026-04-06T00:00:00Z", summaryStatus: "valid" }, inputs: { businessId, submissionPeriod: { startDate: "2025-04-06", endDate: "2026-04-05" } }, adjustableSummaryCalculation: { totalIncome: 100 } };
const input = { nino, businessId, calculationId, businessType: "self-employment", taxYear: "2025-26", submissionId, quarterlySubmissionId, summaryFingerprint: bsasSummaryFingerprint(summary), accountingBasis: "traditional", zeroAdjustments: false, lines: [{ group: "self", section: "expenses", field: "adminCosts", amount: "-10.00", reason: "accounting", explanation: "Prepayment" }], confirm: true, clientData: {} };
const foreignSummary = { ...summary, adjustments: {} };
const foreignInput = { ...input, businessType: "foreign-property", zeroAdjustments: true, lines: [], summaryFingerprint: bsasSummaryFingerprint(foreignSummary) };
const foreignQuarterly = { fromDate: "2025-04-06", toDate: "2026-04-05", foreignProperty: [{ countryCode: "FRA", income: { rentIncome: 100 } }] };
function foreignList(entries: unknown[] = [{ calculationId, requestedDateTime: summary.metadata.requestedDateTime, summaryStatus: "valid", adjustedSummary: false }]) {
  return { businessSources: [{ businessId, typeOfBusiness: "foreign-property", taxYear: "2025-26",
    accountingPeriod: { startDate: "2025-04-06", endDate: "2026-04-05" }, summaries: entries }] };
}
function setForeignSnapshot() {
  const normal = mocks.query.getMockImplementation()!;
  mocks.query.mockImplementation(async (sql: string, values: unknown[]) => sql.includes("SELECT s.id::text AS id")
    ? { rows: [{ id: quarterlySubmissionId, recordBusinessId: "owned", fromDate: "2025-04-06", toDate: "2026-04-05", payload: foreignQuarterly }] }
    : normal(sql, values));
}
function req(body: unknown, method = "POST") { return new NextRequest("http://localhost/api/records/bsas-adjustments", { method, body: JSON.stringify(body) }); }

beforeEach(() => {
  mocks.auth.mockReset().mockResolvedValue({ id: "123" });
  mocks.token.mockReset().mockResolvedValue({ ok: true, accessToken: "secret" });
  mocks.query.mockReset().mockImplementation(async (sql: string) => {
    if (sql.includes("pg_try_advisory_xact_lock")) return { rows: [{ acquired: true }] };
    if (sql.includes("SELECT id::text AS id FROM public.record_businesses")) return { rows: [{ id: "owned" }] };
    if (sql.includes("SELECT s.id::text AS id")) return { rows: [{ id: quarterlySubmissionId, recordBusinessId: "owned", fromDate: "2025-04-06", toDate: "2026-04-05", payload: quarterlyPayload }] };
    if (sql.includes("AS changed")) return { rows: [{ changed: false }] };
    if (sql.includes("INSERT INTO public.bsas_adjustment_submissions")) return { rows: [{ id: submissionId }] };
    return { rows: [] };
  });
  vi.stubGlobal("fetch", vi.fn().mockResolvedValueOnce(Response.json(summary)).mockResolvedValueOnce(Response.json({ accountingType: "ACCRUAL" })).mockResolvedValueOnce(Response.json(quarterlyPayload)).mockResolvedValueOnce(new Response(null, { status: 200 })));
});

describe("audited BSAS adjustment submission", () => {
  it("accepts empty foreign adjustments only after the stateful list confirms the exact unadjusted calculation", async () => {
    setForeignSnapshot();
    vi.mocked(fetch).mockReset().mockResolvedValueOnce(Response.json(foreignSummary))
      .mockResolvedValueOnce(Response.json(foreignList()))
      .mockResolvedValueOnce(Response.json({ accountingType: "ACCRUAL" }))
      .mockResolvedValueOnce(Response.json(foreignQuarterly))
      .mockResolvedValueOnce(new Response(null, { status: 200 }));
    expect((await POST(req(foreignInput))).status).toBe(200);
    const [url, options] = vi.mocked(fetch).mock.calls[1];
    expect(String(url)).toBe(`https://test-api.service.hmrc.gov.uk/individuals/self-assessment/adjustable-summary/${nino}/2025-26?businessId=${businessId}&typeOfBusiness=foreign-property`);
    expect(new Headers(options?.headers).get("Gov-Test-Scenario")).toBe("STATEFUL");
    expect(new Headers(options?.headers).get("Accept")).toBe("application/vnd.hmrc.7.0+json");
    expect(vi.mocked(fetch).mock.calls[4][1]?.method).toBe("POST");
    expect(JSON.parse(String(vi.mocked(fetch).mock.calls[4][1]?.body))).toEqual({ foreignProperty: { zeroAdjustments: true } });
  });

  it.each([
    ["adjusted", [{ calculationId, requestedDateTime: summary.metadata.requestedDateTime, summaryStatus: "valid", adjustedSummary: true }]],
    ["invalid", [{ calculationId, requestedDateTime: summary.metadata.requestedDateTime, summaryStatus: "invalid", adjustedSummary: false }]],
    ["dated", [{ calculationId, requestedDateTime: summary.metadata.requestedDateTime, summaryStatus: "valid", adjustedSummary: false, adjustedDateTime: "2026-04-07T00:00:00Z" }]],
    ["missing", []],
    ["different timestamp", [{ calculationId, requestedDateTime: "2026-04-07T00:00:00Z", summaryStatus: "valid", adjustedSummary: false }]],
    ["duplicate", [{ calculationId, requestedDateTime: summary.metadata.requestedDateTime, summaryStatus: "valid", adjustedSummary: false }, { calculationId, requestedDateTime: summary.metadata.requestedDateTime, summaryStatus: "valid", adjustedSummary: false }]],
  ])("blocks an empty foreign object if list is %s", async (_label, entries) => {
    vi.mocked(fetch).mockReset().mockResolvedValueOnce(Response.json(foreignSummary))
      .mockResolvedValueOnce(Response.json(foreignList(entries)));
    expect((await POST(req(foreignInput))).status).toBe(409);
    expect(fetch).toHaveBeenCalledTimes(2);
    expect(mocks.query.mock.calls.some(([sql]) => sql.includes("INSERT INTO public.bsas_adjustment_submissions"))).toBe(false);
  });

  it.each([
    { ...foreignSummary, adjustments: { zeroAdjustments: true } },
    { ...foreignSummary, adjustments: { countryLevelDetail: [] } },
    { ...foreignSummary, metadata: { ...summary.metadata, adjustedDateTime: "2026-04-07T00:00:00Z" } },
    { ...foreignSummary, adjustedSummaryCalculation: {} },
  ])("blocks foreign responses that show or may indicate an adjustment", async (adjusted) => {
    vi.mocked(fetch).mockReset().mockResolvedValueOnce(Response.json(adjusted));
    expect((await POST(req({ ...foreignInput, summaryFingerprint: bsasSummaryFingerprint(adjusted) }))).status).toBe(409);
    expect(fetch).toHaveBeenCalledOnce();
  });

  it("does not generalize the foreign empty-object exception to UK or self-employment", async () => {
    for (const businessType of ["uk-property", "self-employment"]) {
      vi.mocked(fetch).mockReset().mockResolvedValueOnce(Response.json(foreignSummary));
      expect((await POST(req({ ...foreignInput, businessType }))).status).toBe(409);
      expect(fetch).toHaveBeenCalledOnce();
    }
  });

  it("fails closed when the foreign list is malformed or belongs to another business", async () => {
    for (const result of [{ businessSources: "bad" }, { businessSources: [{ ...foreignList().businessSources[0], businessId: "XAIS12345678911" }] }]) {
      vi.mocked(fetch).mockReset().mockResolvedValueOnce(Response.json(foreignSummary)).mockResolvedValueOnce(Response.json(result));
      expect((await POST(req(foreignInput))).status).toBe(502);
      expect(fetch).toHaveBeenCalledTimes(2);
    }
  });

  it("preserves an HMRC list failure and blocks a changed foreign fingerprint", async () => {
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    vi.mocked(fetch).mockReset().mockResolvedValueOnce(Response.json(foreignSummary))
      .mockResolvedValueOnce(Response.json({ code: "SERVER_ERROR", message: "Unavailable" }, { status: 503 }));
    expect((await POST(req(foreignInput))).status).toBe(503);
    expect(fetch).toHaveBeenCalledTimes(2);
    vi.mocked(fetch).mockReset().mockResolvedValueOnce(Response.json(foreignSummary));
    expect((await POST(req({ ...foreignInput, summaryFingerprint: "a".repeat(64) }))).status).toBe(409);
    expect(fetch).toHaveBeenCalledOnce();
    expect(mocks.query.mock.calls.some(([sql]) => sql.includes("INSERT INTO public.bsas_adjustment_submissions"))).toBe(false);
  });

  it("still blocks a locally accepted adjustment even if HMRC's list says unadjusted", async () => {
    setForeignSnapshot();
    const normal = mocks.query.getMockImplementation()!;
    mocks.query.mockImplementation(async (sql: string, values: unknown[]) =>
      sql.includes("calculation_id = $4") ? { rows: [{ id: submissionId }] } : normal(sql, values));
    vi.mocked(fetch).mockReset().mockResolvedValueOnce(Response.json(foreignSummary))
      .mockResolvedValueOnce(Response.json(foreignList()))
      .mockResolvedValueOnce(Response.json({ accountingType: "ACCRUAL" }))
      .mockResolvedValueOnce(Response.json(foreignQuarterly));
    expect((await POST(req(foreignInput))).status).toBe(409);
    expect(fetch).toHaveBeenCalledTimes(4);
    expect(mocks.query.mock.calls.some(([sql]) => sql.includes("INSERT INTO public.bsas_adjustment_submissions"))).toBe(false);
  });

  it("stores reviewed original, lines, basis and payload before the stateful Sandbox POST", async () => {
    const response = await POST(req(input));
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ success: true, submissionId });
    const insert = mocks.query.mock.calls.find(([sql]) => sql.includes("INSERT INTO public.bsas_adjustment_submissions"));
    expect(insert![1][5]).toBe("traditional");
    expect(JSON.parse(insert![1][7])).toEqual(summary.adjustableSummaryCalculation);
    expect(JSON.parse(insert![1][8])).toEqual({ expenses: { adminCosts: -10 } });
    expect(JSON.parse(insert![1][9])).toEqual(input.lines);
    const [url, options] = vi.mocked(fetch).mock.calls[3];
    expect(url).toBe(`https://test-api.service.hmrc.gov.uk/individuals/self-assessment/adjustable-summary/${nino}/self-employment/${calculationId}/adjust/2025-26`);
    expect(options?.method).toBe("POST");
    expect(new Headers(options?.headers).get("Accept")).toBe("application/vnd.hmrc.7.0+json");
    expect(new Headers(options?.headers).get("Gov-Test-Scenario")).toBe("STATEFUL");
    expect(mocks.query.mock.calls.findIndex(([sql]) => sql === "COMMIT")).toBeLessThan(mocks.query.mock.calls.findIndex(([sql]) => sql.includes("SET outcome = 'succeeded'")));
  });
  it("rejects a 2026 foreign adjustment ID absent from HMRC's property list before snapshot or write", async () => {
    const taxYear = "2026-27";
    const source = { ...summary, metadata: { ...summary.metadata, taxYear },
      inputs: { ...summary.inputs, submissionPeriod: { startDate: "2026-04-06", endDate: "2027-04-05" } } };
    const unowned = "99999999-9999-4999-8999-999999999999";
    const lines = [{ group: unowned, section: "expenses", field: "repairsAndMaintenance", amount: "-10.00", reason: "accounting", explanation: "Fixture" }];
    vi.mocked(fetch).mockReset().mockResolvedValueOnce(Response.json(source))
      .mockResolvedValueOnce(Response.json({ accountingType: "ACCRUAL" }))
      .mockResolvedValueOnce(Response.json({ foreignPropertyDetails: [{ propertyId: "8e8b8450-dc1b-4360-8109-7067337b42cb",
        propertyName: "Example", countryCode: "FRA", submittedOn: "2026-05-01T00:00:00Z" }] }));
    const response = await POST(req({ ...input, businessType: "foreign-property", taxYear, lines, summaryFingerprint: bsasSummaryFingerprint(source) }));
    expect(response.status).toBe(409);
    expect((await response.json()).error).toContain("property ID does not match");
    expect(fetch).toHaveBeenCalledTimes(3);
    expect(mocks.query.mock.calls.some(([sql]) => sql.includes("INSERT INTO public.bsas_adjustment_submissions"))).toBe(false);
  });
  it.each([
    ["uk-property", 2025, "cash", "tax"],
    ["uk-property", 2025, "traditional", "accounting"],
    ["foreign-property", 2025, "cash", "tax"],
    ["foreign-property", 2025, "traditional", "accounting"],
    ["uk-property", 2026, "traditional", "accounting"],
    ["foreign-property", 2026, "traditional", "accounting"],
  ] as const)("snapshots and sends explained non-zero %s %i adjustments on %s basis", async (type, year, basis, reason) => {
    const taxYear = `${year}-${String(year + 1).slice(-2)}`;
    const start = `${year}-04-06`, end = `${year + 1}-04-05`;
    const propertyId = "8e8b8450-dc1b-4360-8109-7067337b42cb";
    const source = { ...summary, metadata: { ...summary.metadata, taxYear },
      inputs: { ...summary.inputs, submissionPeriod: { startDate: start, endDate: end } } };
    const quarterly = { fromDate: start, toDate: end, ...(type === "uk-property"
      ? { ukProperty: { income: { periodAmount: 100 }, expenses: { repairsAndMaintenance: 30 } } }
      : { foreignProperty: [{ [year === 2025 ? "countryCode" : "propertyId"]: year === 2025 ? "FRA" : propertyId,
        income: { rentIncome: { rentAmount: 100 } }, expenses: { repairsAndMaintenance: 30 } }] }) };
    const group = type === "uk-property" ? "uk" : year === 2025 ? "FRA" : propertyId;
    const lines = [{ group, section: "expenses", field: "repairsAndMaintenance", amount: "-10.00", reason, explanation: "Reviewed expense" }];
    const expected = type === "uk-property" ? { ukProperty: { expenses: { repairsAndMaintenance: -10 } } }
      : { foreignProperty: { [year === 2025 ? "countryLevelDetail" : "propertyLevelDetail"]:
        [{ [year === 2025 ? "countryCode" : "propertyId"]: group, expenses: { repairsAndMaintenance: -10 } }] } };
    const normal = mocks.query.getMockImplementation()!;
    mocks.query.mockImplementation(async (sql: string, values: unknown[]) => sql.includes("SELECT s.id::text AS id")
      ? { rows: [{ id: quarterlySubmissionId, recordBusinessId: "owned", fromDate: start, toDate: end, payload: quarterly }] }
      : normal(sql, values));
    const fetchMock = vi.mocked(fetch).mockReset().mockResolvedValueOnce(Response.json(source))
      .mockResolvedValueOnce(Response.json({ accountingType: basis === "cash" ? "CASH" : "ACCRUAL" }));
    if (type === "foreign-property" && year === 2026) fetchMock.mockResolvedValueOnce(Response.json({
      foreignPropertyDetails: [{ propertyId, propertyName: "Example", countryCode: "FRA", submittedOn: "2026-05-01T00:00:00Z" }],
    }));
    fetchMock.mockResolvedValueOnce(Response.json(quarterly)).mockResolvedValueOnce(new Response(null, { status: 200 }));
    const response = await POST(req({ ...input, businessType: type, taxYear, accountingBasis: basis, lines,
      summaryFingerprint: bsasSummaryFingerprint(source) }));
    expect(response.status).toBe(200);
    const [url, options] = fetchMock.mock.calls[fetchMock.mock.calls.length - 1];
    expect(url).toBe(`https://test-api.service.hmrc.gov.uk/individuals/self-assessment/adjustable-summary/${nino}/${type}/${calculationId}/adjust/${taxYear}`);
    expect(options?.method).toBe("POST");
    expect(new Headers(options?.headers).get("Accept")).toBe("application/vnd.hmrc.7.0+json");
    expect(new Headers(options?.headers).get("Gov-Test-Scenario")).toBe("STATEFUL");
    expect(JSON.parse(String(options?.body))).toEqual(expected);
    const insert = mocks.query.mock.calls.find(([sql]) => sql.includes("INSERT INTO public.bsas_adjustment_submissions"));
    expect(insert![1][5]).toBe(basis);
    expect(JSON.parse(insert![1][8])).toEqual(expected);
    expect(JSON.parse(insert![1][9])).toEqual(lines);
    expect(mocks.query.mock.calls.findIndex(([sql]) => sql === "COMMIT")).toBeLessThan(mocks.query.mock.calls.findIndex(([sql]) => sql.includes("SET outcome = 'succeeded'")));
  });
  it.each(["uk-property", "foreign-property"] as const)("rejects an accrual on cash basis before any %s HMRC request", async (type) => {
    const result = await POST(req({ ...input, businessType: type, accountingBasis: "cash",
      lines: [{ group: type === "uk-property" ? "uk" : "FRA", section: "expenses", field: "repairsAndMaintenance",
        amount: "-10", reason: "accounting", explanation: "Prepayment" }] }));
    expect(result.status).toBe(400);
    expect(fetch).not.toHaveBeenCalled();
    expect(mocks.query.mock.calls.some(([sql]) => sql.includes("INSERT INTO public.bsas_adjustment_submissions"))).toBe(false);
  });
  it.each(["uk-property", "foreign-property"] as const)("sends a 2025 %s finance-cost delta but rejects the 2026 field before contacting HMRC", async (type) => {
    const quarterly = { fromDate: "2025-04-06", toDate: "2026-04-05", ...(type === "uk-property"
      ? { ukProperty: { expenses: { residentialFinancialCost: 20 } } }
      : { foreignProperty: [{ countryCode: "FRA", expenses: { residentialFinancialCost: 20 } }] }) };
    const lines = [{ group: type === "uk-property" ? "uk" : "FRA", section: "expenses", field: "residentialFinancialCost",
      amount: "-5.00", reason: "tax", explanation: "Reviewed restricted cost" }];
    const expected = type === "uk-property" ? { ukProperty: { expenses: { residentialFinancialCost: -5 } } }
      : { foreignProperty: { countryLevelDetail: [{ countryCode: "FRA", expenses: { residentialFinancialCost: -5 } }] } };
    const normal = mocks.query.getMockImplementation()!;
    mocks.query.mockImplementation(async (sql: string, values: unknown[]) => sql.includes("SELECT s.id::text AS id")
      ? { rows: [{ id: quarterlySubmissionId, recordBusinessId: "owned", fromDate: quarterly.fromDate, toDate: quarterly.toDate, payload: quarterly }] }
      : normal(sql, values));
    vi.mocked(fetch).mockReset().mockResolvedValueOnce(Response.json(summary))
      .mockResolvedValueOnce(Response.json({ accountingType: "CASH" }))
      .mockResolvedValueOnce(Response.json(quarterly))
      .mockResolvedValueOnce(new Response(null, { status: 200 }));
    expect((await POST(req({ ...input, businessType: type, accountingBasis: "cash", lines }))).status).toBe(200);
    expect(JSON.parse(String(vi.mocked(fetch).mock.calls[3][1]?.body))).toEqual(expected);
    vi.mocked(fetch).mockReset();
    expect((await POST(req({ ...input, businessType: type, taxYear: "2026-27", accountingBasis: "cash",
      lines: [{ ...lines[0], group: type === "uk-property" ? "uk" : "8e8b8450-dc1b-4360-8109-7067337b42cb" }] }))).status).toBe(400);
    expect(fetch).not.toHaveBeenCalled();
  });
  it("preserves an HMRC rejection of a resulting value as a failed non-zero adjustment", async () => {
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    vi.mocked(fetch).mockReset().mockResolvedValueOnce(Response.json(summary))
      .mockResolvedValueOnce(Response.json({ accountingType: "ACCRUAL" }))
      .mockResolvedValueOnce(Response.json(quarterlyPayload))
      .mockResolvedValueOnce(Response.json({ code: "RULE_RESULTING_VALUE_NOT_PERMITTED", message: "Invalid result" }, { status: 400 }));
    const response = await POST(req(input));
    expect(response.status).toBe(400);
    expect(await response.json()).toMatchObject({ submissionId, status: 400, details: { code: "RULE_RESULTING_VALUE_NOT_PERMITTED" } });
    expect(mocks.query.mock.calls.some(([sql, values]) => sql.includes("SET outcome = $3") && values[2] === "failed")).toBe(true);
  });
  it.each([302, 304])("records a terminal %s as unknown without forwarding a redirect", async (status) => {
    vi.mocked(fetch).mockReset().mockResolvedValueOnce(Response.json(summary))
      .mockResolvedValueOnce(Response.json({ accountingType: "ACCRUAL" }))
      .mockResolvedValueOnce(Response.json(quarterlyPayload))
      .mockResolvedValueOnce(new Response(null, { status }));
    const response = await POST(req(input));
    expect(response.status).toBe(502);
    expect(response.headers.get("location")).toBeNull();
    expect(mocks.query.mock.calls.find(([sql]) => sql.includes("SET outcome = 'unknown'"))![1][2]).toBe(status);
    expect(fetch).toHaveBeenCalledTimes(4);
  });
  it.each([
    ["unexpected status", () => new Response(null, { status: 204 })],
    ["unexpected body", () => Response.json({ unexpected: true })],
  ])("records a BSAS %s as unknown", async (_label, result) => {
    vi.mocked(fetch).mockReset().mockResolvedValueOnce(Response.json(summary))
      .mockResolvedValueOnce(Response.json({ accountingType: "ACCRUAL" }))
      .mockResolvedValueOnce(Response.json(quarterlyPayload))
      .mockResolvedValueOnce(result());
    const response = await POST(req(input));
    expect(response.status).toBe(502);
    expect((await response.json()).error).toContain("Check whether");
    expect(mocks.query.mock.calls.some(([sql]) => sql.includes("SET outcome = 'unknown'"))).toBe(true);
    expect(fetch).toHaveBeenCalledTimes(4);
  });
  it.each([408, 503])("preserves %s and records an unknown BSAS adjustment", async (status) => {
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    vi.mocked(fetch).mockReset().mockResolvedValueOnce(Response.json(summary))
      .mockResolvedValueOnce(Response.json({ accountingType: "ACCRUAL" }))
      .mockResolvedValueOnce(Response.json(quarterlyPayload))
      .mockResolvedValueOnce(Response.json({ code: "SERVER_ERROR", message: "Unavailable" }, { status }));
    const response = await POST(req(input));
    expect(response.status).toBe(status);
    expect(await response.json()).toMatchObject({ outcome: "unknown", submissionId });
    expect(mocks.query.mock.calls.find(([sql]) => sql.includes("SET outcome = $3"))![1][2]).toBe("unknown");
    vi.restoreAllMocks();
  });
  it("accepts omitted optional zero amounts but rejects a non-zero mismatch before adjusting", async () => {
    vi.mocked(fetch).mockReset().mockResolvedValueOnce(Response.json(summary))
      .mockResolvedValueOnce(Response.json({ accountingType: "ACCRUAL" }))
      .mockResolvedValueOnce(Response.json({ ...quarterlyPayload, periodExpenses: { adminCosts: 0 } }))
      .mockResolvedValueOnce(new Response(null, { status: 200 }));
    expect((await POST(req(input))).status).toBe(200);
    vi.mocked(fetch).mockReset().mockResolvedValueOnce(Response.json(summary))
      .mockResolvedValueOnce(Response.json({ accountingType: "ACCRUAL" }))
      .mockResolvedValueOnce(Response.json({ ...quarterlyPayload, periodExpenses: { adminCosts: 1 } }));
    expect((await POST(req(input))).status).toBe(409);
    expect(fetch).toHaveBeenCalledTimes(3);
  });
  it("rejects changed source summaries or modified digital records before HMRC write", async () => {
    expect((await POST(req({ ...input, summaryFingerprint: "a".repeat(64) }))).status).toBe(409);
    expect(fetch).toHaveBeenCalledOnce();
    const normal = mocks.query.getMockImplementation()!;
    mocks.query.mockImplementation(async (sql: string, values: unknown[]) => sql.includes("AS changed") ? { rows: [{ changed: true }] } : normal(sql, values));
    vi.mocked(fetch).mockReset().mockResolvedValueOnce(Response.json(summary)).mockResolvedValueOnce(Response.json({ accountingType: "ACCRUAL" })).mockResolvedValueOnce(Response.json(quarterlyPayload));
    const response = await POST(req(input));
    expect(response.status).toBe(409);
    expect((await response.json()).error).toContain("Digital records changed");
    expect(fetch).toHaveBeenCalledTimes(3);
  });
  it("records transport failure after the snapshot as unknown", async () => {
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    vi.mocked(fetch).mockReset().mockResolvedValueOnce(Response.json(summary)).mockResolvedValueOnce(Response.json({ accountingType: "ACCRUAL" })).mockResolvedValueOnce(Response.json(quarterlyPayload)).mockRejectedValueOnce(new Error("secret"));
    const response = await POST(req(input));
    expect(response.status).toBe(502);
    expect(await response.json()).toMatchObject({ submissionId, error: expect.stringContaining("unknown") });
    expect(mocks.query.mock.calls.some(([sql]) => sql.includes("SET outcome = 'unknown'"))).toBe(true);
    vi.restoreAllMocks();
  });
  it("blocks an unresolved quarterly or BSAS submission and refuses unconfirmed input", async () => {
    expect((await POST(req({ ...input, confirm: false }))).status).toBe(400);
    const normal = mocks.query.getMockImplementation()!;
    mocks.query.mockImplementation(async (sql: string, values: unknown[]) => sql.includes("UNION ALL") && sql.includes("bsas_adjustment_submissions")
      ? { rows: [{ id: submissionId }] } : normal(sql, values));
    expect((await POST(req(input))).status).toBe(409);
    expect(fetch).toHaveBeenCalledTimes(3);
  });
  it("blocks adjustments if the selected basis differs from HMRC's recorded type", async () => {
    vi.mocked(fetch).mockReset().mockResolvedValueOnce(Response.json(summary)).mockResolvedValueOnce(Response.json({ accountingType: "CASH" }));
    const response = await POST(req(input));
    expect(response.status).toBe(409);
    expect((await response.json()).error).toContain("does not match");
    expect(fetch).toHaveBeenCalledTimes(2);
  });
  it("accepts a matching calendar-year snapshot without consulting the latest election", async () => {
    const calendarPayload = { ...quarterlyPayload, periodDates: { periodStartDate: "2025-04-01", periodEndDate: "2026-03-31" } };
    const calendarSummary = { ...summary, inputs: { ...summary.inputs, submissionPeriod: { startDate: "2025-04-01", endDate: "2026-03-31" } } };
    const normal = mocks.query.getMockImplementation()!;
    mocks.query.mockImplementation(async (sql: string, values: unknown[]) => sql.includes("SELECT s.id::text AS id")
      ? { rows: [{ id: quarterlySubmissionId, recordBusinessId: "owned", fromDate: "2025-04-01", toDate: "2026-03-31", payload: calendarPayload }] }
      : normal(sql, values));
    vi.mocked(fetch).mockReset().mockResolvedValueOnce(Response.json(calendarSummary))
      .mockResolvedValueOnce(Response.json({ accountingType: "ACCRUAL" })).mockResolvedValueOnce(Response.json(calendarPayload))
      .mockResolvedValueOnce(new Response(null, { status: 200 }));
    expect((await POST(req({ ...input, summaryFingerprint: bsasSummaryFingerprint(calendarSummary) }))).status).toBe(200);
    expect(fetch).toHaveBeenCalledTimes(4);
    expect(String(vi.mocked(fetch).mock.calls[3][0])).toContain("/adjust/");
  });
  it("accepts a matching transition-year snapshot without relying on a later choice", async () => {
    const payload = { ...quarterlyPayload, periodDates: { periodStartDate: "2025-04-06", periodEndDate: "2026-03-31" } };
    const earlier = { ...summary, inputs: { ...summary.inputs, submissionPeriod: { startDate: "2025-04-06", endDate: "2026-03-31" } } };
    const normal = mocks.query.getMockImplementation()!;
    mocks.query.mockImplementation(async (sql: string, values: unknown[]) => sql.includes("SELECT s.id::text AS id")
      ? { rows: [{ id: quarterlySubmissionId, recordBusinessId: "owned", fromDate: "2025-04-06", toDate: "2026-03-31", payload }] }
      : normal(sql, values));
    vi.mocked(fetch).mockReset().mockResolvedValueOnce(Response.json(earlier))
      .mockResolvedValueOnce(Response.json({ accountingType: "ACCRUAL" })).mockResolvedValueOnce(Response.json(payload))
      .mockResolvedValueOnce(new Response(null, { status: 200 }));
    const response = await POST(req({ ...input, summaryFingerprint: bsasSummaryFingerprint(earlier) }));
    expect(response.status).toBe(200);
    expect(fetch).toHaveBeenCalledTimes(4);
  });
  it.each([
    ["uk-property", { ukProperty: { income: { periodAmount: 100 } } }],
    ["foreign-property", { foreignProperty: [{ countryCode: "FRA", income: { periodAmount: 100 } }] }],
  ])("accepts matching historical calendar snapshots for %s without querying the latest choice", async (type, group) => {
    const payload = { fromDate: "2025-04-01", toDate: "2026-03-31", ...group };
    const calendar = { ...summary, inputs: { ...summary.inputs, submissionPeriod: { startDate: "2025-04-01", endDate: "2026-03-31" } } };
    const normal = mocks.query.getMockImplementation()!;
    mocks.query.mockImplementation(async (sql: string, values: unknown[]) => sql.includes("SELECT s.id::text AS id")
      ? { rows: [{ id: quarterlySubmissionId, recordBusinessId: "owned", fromDate: "2025-04-01", toDate: "2026-03-31", payload }] }
      : normal(sql, values));
    vi.mocked(fetch).mockReset().mockResolvedValueOnce(Response.json(calendar))
      .mockResolvedValueOnce(Response.json({ accountingType: "ACCRUAL" })).mockResolvedValueOnce(Response.json(payload))
      .mockResolvedValueOnce(new Response(null, { status: 200 }));
    expect((await POST(req({ ...input, businessType: type, zeroAdjustments: true, lines: [], summaryFingerprint: bsasSummaryFingerprint(calendar) }))).status).toBe(200);
    expect(fetch).toHaveBeenCalledTimes(4);
    expect(String(vi.mocked(fetch).mock.calls[3][0])).toContain(`/${type}/${calculationId}/adjust/`);
  });
  it("rejects a calendar snapshot that does not match the HMRC summary period", async () => {
    const payload = { ...quarterlyPayload, periodDates: { periodStartDate: "2025-04-01", periodEndDate: "2026-03-31" } };
    const final = { ...summary, inputs: { ...summary.inputs, submissionPeriod: { startDate: "2025-04-06", endDate: "2026-03-31" } } };
    const normal = mocks.query.getMockImplementation()!;
    mocks.query.mockImplementation(async (sql: string, values: unknown[]) => sql.includes("SELECT s.id::text AS id")
      ? { rows: [{ id: quarterlySubmissionId, recordBusinessId: "owned", fromDate: "2025-04-01", toDate: "2026-03-31", payload }] }
      : normal(sql, values));
    vi.mocked(fetch).mockReset().mockResolvedValueOnce(Response.json(final))
      .mockResolvedValueOnce(Response.json({ accountingType: "ACCRUAL" })).mockResolvedValueOnce(Response.json(payload));
    const response = await POST(req({ ...input, summaryFingerprint: bsasSummaryFingerprint(final) }));
    expect(response.status).toBe(409);
    expect((await response.json()).error).toContain("does not match");
    expect(fetch).toHaveBeenCalledTimes(3);
    expect(mocks.query.mock.calls.some(([sql]) => sql.includes("INSERT INTO public.bsas_adjustment_submissions"))).toBe(false);
  });
  it("rejects a calendar snapshot that does not match the retrieved cumulative payload", async () => {
    const payload = { ...quarterlyPayload, periodDates: { periodStartDate: "2025-04-01", periodEndDate: "2026-03-31" } };
    const final = { ...summary, inputs: { ...summary.inputs, submissionPeriod: { startDate: "2025-04-01", endDate: "2026-03-31" } } };
    const normal = mocks.query.getMockImplementation()!;
    mocks.query.mockImplementation(async (sql: string, values: unknown[]) => sql.includes("SELECT s.id::text AS id")
      ? { rows: [{ id: quarterlySubmissionId, recordBusinessId: "owned", fromDate: "2025-04-01", toDate: "2026-03-31", payload }] }
      : normal(sql, values));
    vi.mocked(fetch).mockReset().mockResolvedValueOnce(Response.json(final))
      .mockResolvedValueOnce(Response.json({ accountingType: "ACCRUAL" }))
      .mockResolvedValueOnce(Response.json({ ...payload, periodIncome: { turnover: 101 } }));
    expect((await POST(req({ ...input, summaryFingerprint: bsasSummaryFingerprint(final) }))).status).toBe(409);
    expect(fetch).toHaveBeenCalledTimes(3);
    expect(mocks.query.mock.calls.some(([sql]) => sql.includes("INSERT INTO public.bsas_adjustment_submissions"))).toBe(false);
  });
  it("does not treat an arbitrary earlier date as final without matching cessation", async () => {
    const payload = { ...quarterlyPayload, periodDates: { periodStartDate: "2025-04-06", periodEndDate: "2025-12-31" } };
    const partial = { ...summary, inputs: { ...summary.inputs, submissionPeriod: { startDate: "2025-04-06", endDate: "2025-12-31" } } };
    const normal = mocks.query.getMockImplementation()!;
    mocks.query.mockImplementation(async (sql: string, values: unknown[]) => sql.includes("SELECT s.id::text AS id")
      ? { rows: [{ id: quarterlySubmissionId, recordBusinessId: "owned", fromDate: "2025-04-06", toDate: "2025-12-31", payload }] }
      : normal(sql, values));
    vi.mocked(fetch).mockReset().mockResolvedValueOnce(Response.json(partial))
      .mockResolvedValueOnce(Response.json({ accountingType: "ACCRUAL" })).mockResolvedValueOnce(Response.json(payload))
      .mockResolvedValueOnce(Response.json({ businessId, typeOfBusiness: "self-employment", cessationDate: "2026-02-01" }));
    expect((await POST(req({ ...input, summaryFingerprint: bsasSummaryFingerprint(partial) }))).status).toBe(409);
    expect(fetch).toHaveBeenCalledTimes(4);
    expect(mocks.query.mock.calls.some(([sql]) => sql.includes("INSERT INTO public.bsas_adjustment_submissions"))).toBe(false);
  });
  it("accepts a final short period when HMRC confirms cessation on its end date", async () => {
    const payload = { ...quarterlyPayload, periodDates: { periodStartDate: "2025-08-15", periodEndDate: "2025-11-20" } };
    const final = { ...summary, inputs: { ...summary.inputs, submissionPeriod: { startDate: "2025-08-15", endDate: "2025-11-20" } } };
    const normal = mocks.query.getMockImplementation()!;
    mocks.query.mockImplementation(async (sql: string, values: unknown[]) => sql.includes("SELECT s.id::text AS id")
      ? { rows: [{ id: quarterlySubmissionId, recordBusinessId: "owned", fromDate: "2025-08-15", toDate: "2025-11-20", payload }] }
      : normal(sql, values));
    vi.mocked(fetch).mockReset().mockResolvedValueOnce(Response.json(final))
      .mockResolvedValueOnce(Response.json({ accountingType: "ACCRUAL" })).mockResolvedValueOnce(Response.json(payload))
      .mockResolvedValueOnce(Response.json({ businessId, typeOfBusiness: "self-employment", cessationDate: "2025-11-20" }))
      .mockResolvedValueOnce(new Response(null, { status: 200 }));
    expect((await POST(req({ ...input, summaryFingerprint: bsasSummaryFingerprint(final) }))).status).toBe(200);
  });
  it("requires an owned pending adjustment to reconcile", async () => {
    expect((await PATCH(req({ submissionId, decision: "received", note: "checked", confirm: true }, "PATCH"))).status).toBe(404);
    expect((await PATCH(req({ submissionId, decision: "received", note: "", confirm: true }, "PATCH"))).status).toBe(400);
  });
});
