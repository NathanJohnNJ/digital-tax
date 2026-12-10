import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { GET, POST } from "@/app/api/records/quarterly-preview/route";
import { getAuthenticatedAppUser } from "@/lib/appUser";

const { query } = vi.hoisted(() => ({ query: vi.fn() }));
vi.mock("@/lib/db", () => ({ pool: { query } }));
vi.mock("@/lib/appUser", () => ({ getAuthenticatedAppUser: vi.fn() }));

const url = "http://localhost/api/records/quarterly-preview?businessId=XAIS12345678910&fromDate=2025-04-06&toDate=2025-07-05";

describe("saved record quarterly preview", () => {
  beforeEach(() => {
    query.mockReset();
    vi.mocked(getAuthenticatedAppUser).mockResolvedValue({ id: "123" });
  });

  it("aggregates only the authenticated user's active business records in the requested date range", async () => {
    query.mockResolvedValue({ rows: [
      { recordBusinessId: "id", recordType: "expense", category: "adminCosts", recordCount: "2", amountGbp: "-0.10", recordVersions: "id1:1,id2:1", records: [{ id: "id1", version: 1, date: "2025-05-01", amountGbp: "0.10" }] },
      { recordBusinessId: "id", recordType: "income", category: "turnover", recordCount: "1", amountGbp: "100.00", recordVersions: "id3:1" },
    ] });
    const response = await GET(new NextRequest(url));
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("private, no-store");
    const body = await response.json();
    expect(body).toMatchObject({
      fromDate: "2025-04-06", toDate: "2025-07-05", recordBusinessId: "id",
      totals: [
        { recordType: "expense", category: "adminCosts", recordCount: "2", amountGbp: "-0.10" },
        { recordType: "income", category: "turnover", recordCount: "1", amountGbp: "100.00" },
      ],
    });
    expect(body.fingerprint).toMatch(/^[a-f0-9]{64}$/);
    expect(body.records).toEqual([{ id: "id1", version: 1, date: "2025-05-01", amountGbp: "0.10" }]);
    expect(body.cumulativePayload).toMatchObject({ periodIncome: { turnover: 100 }, periodExpenses: { adminCosts: -0.1 } });
    expect(body.cumulativePayload).not.toHaveProperty("periodDisallowableExpenses");
    expect(query).toHaveBeenCalledWith(expect.stringContaining("b.user_id = $1"), ["123", "XAIS12345678910", "2025-04-06", "2025-07-05"]);
    const sql = query.mock.calls[0][0];
    expect(sql).toContain("r.user_id = b.user_id");
    expect(sql).toContain("r.archived_at IS NULL");
    expect(sql).toContain("b.type_of_business = 'self-employment'");
    expect(sql).toContain("b.is_active = true");
    expect(sql).toContain("sum(r.amount_gbp)");
  });

  it("returns an empty preview for an owned business with no records", async () => {
    query.mockResolvedValue({ rows: [{ recordBusinessId: "id", recordType: null, category: null }] });
    const response = await GET(new NextRequest(url));
    expect(response.status).toBe(200);
    expect((await response.json()).totals).toEqual([]);
  });

  it("shows a mapping error instead of offering an invalid HMRC payload", async () => {
    query.mockResolvedValue({ rows: [{ recordBusinessId: "id", recordType: "income", category: "turnover", recordCount: "1", amountGbp: "-1.00", recordVersions: "id:1" }] });
    const response = await GET(new NextRequest(url));
    const body = await response.json();
    expect(response.status).toBe(200);
    expect(body.mappingError).toContain("outside HMRC");
    expect(body).not.toHaveProperty("cumulativePayload");
  });

  it("does not reveal a different user's business", async () => {
    query.mockResolvedValue({ rows: [] });
    const response = await GET(new NextRequest(url));
    expect(response.status).toBe(404);
  });

  it("rejects unauthenticated and invalid requests without querying", async () => {
    vi.mocked(getAuthenticatedAppUser).mockResolvedValueOnce(null);
    expect((await GET(new NextRequest(url))).status).toBe(401);
    expect((await GET(new NextRequest(url.replace("2025-07-05", "2025-02-30")))).status).toBe(400);
    expect((await GET(new NextRequest(url.replace("2025-07-05", "2025-04-05")))).status).toBe(400);
    expect(query).not.toHaveBeenCalled();
  });

  it("returns a safe error if the database fails", async () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => undefined);
    query.mockRejectedValue(new Error("private database data"));
    const response = await GET(new NextRequest(url));
    expect(response.status).toBe(500);
    expect(await response.json()).toEqual({ error: "Unable to review digital records" });
    expect(JSON.stringify(log.mock.calls)).not.toContain("private database data");
    log.mockRestore();
  });

  it("reviews calendar dates and explicit adjustments from owned saved records", async () => {
    query.mockResolvedValue({ rows: [
      { recordBusinessId: "id", recordType: "expense", category: "adminCosts", recordCount: "1", amountGbp: "30.00", recordVersions: "id1:1", records: [] },
    ] });
    const body = { businessId: "XAIS12345678910", businessType: "self-employment", taxYear: "2025-26", fromDate: "2025-04-01", toDate: "2025-06-30",
      adjustments: [{ section: "expense", category: "adminCosts", amount: "-5", explanation: "Private share" }] };
    const response = await POST(new NextRequest(url, { method: "POST", body: JSON.stringify(body) }));
    expect(response.status).toBe(200);
    const result = await response.json();
    expect(result.cumulativePayload.periodExpenses.adminCosts).toBe(25);
    expect(result.adjustments).toEqual(body.adjustments);
    expect(result.fingerprint).toMatch(/^[a-f0-9]{64}$/);
    expect(query).toHaveBeenCalledWith(expect.anything(), ["123", body.businessId, body.fromDate, body.toDate]);
    expect((await POST(new NextRequest(url, { method: "POST", body: JSON.stringify({ ...body, adjustments: [{ ...body.adjustments[0], explanation: "" }] }) }))).status).toBe(400);
  });
});
