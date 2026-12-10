import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { GET, POST } from "@/app/api/records/submissions/route";
import { getAuthenticatedAppUser } from "@/lib/appUser";

const mocks = vi.hoisted(() => {
  const query = vi.fn();
  const release = vi.fn();
  return { query, release, poolQuery: vi.fn(), connect: vi.fn(async () => ({ query, release })) };
});
vi.mock("@/lib/db", () => ({ pool: { query: mocks.poolQuery, connect: mocks.connect } }));
vi.mock("@/lib/appUser", () => ({ getAuthenticatedAppUser: vi.fn() }));
const submissionId = "22222222-2222-4222-8222-222222222222";
const listUrl = "http://localhost/api/records/submissions?businessId=XAIS12345678910&taxYear=2025-26";
function post(overrides: Record<string, unknown> = {}) {
  return new NextRequest("http://localhost/api/records/submissions", {
    method: "POST",
    body: JSON.stringify({ submissionId, decision: "received", note: "Checked the HMRC summary", confirm: true, ...overrides }),
  });
}

describe("record submission history and reconciliation", () => {
  beforeEach(() => {
    vi.mocked(getAuthenticatedAppUser).mockResolvedValue({ id: "123" });
    mocks.query.mockReset();
    mocks.poolQuery.mockReset();
    mocks.connect.mockClear();
    mocks.release.mockClear();
  });

  it("lists only the account's business and year, without exposing request keys", async () => {
    mocks.poolQuery.mockResolvedValue({ rows: [{ submissionId, outcome: "unknown", reconciliation: null }] });
    const response = await GET(new NextRequest(listUrl));
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("private, no-store");
    expect((await response.json()).submissions).toEqual([{ submissionId, outcome: "unknown", reconciliation: null }]);
    expect(mocks.poolQuery).toHaveBeenCalledWith(expect.stringContaining("s.user_id = $1"), ["123", "XAIS12345678910", "2025-26"]);
  });

  it("records the user's HMRC check without changing the original uncertain outcome", async () => {
    mocks.query.mockResolvedValueOnce({ rows: [{ businessId: "XAIS12345678910", taxYear: "2025-26" }] })
      .mockResolvedValueOnce({ rows: [] })
      .mockResolvedValueOnce({ rows: [{ acquired: true }] })
      .mockResolvedValueOnce({ rows: [{ id: submissionId }] })
      .mockResolvedValueOnce({ rows: [] });
    const response = await POST(post());
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ success: true });
    expect(mocks.query.mock.calls[0][1]).toEqual([submissionId, "123"]);
    expect(mocks.query.mock.calls[2][0]).toContain("pg_try_advisory_xact_lock");
    expect(mocks.query.mock.calls[3][0]).toContain("outcome IN ('pending', 'unknown')");
    expect(mocks.query.mock.calls[3][0]).not.toContain("SET outcome");
    expect(mocks.query.mock.calls[3][1]).toEqual([submissionId, "123", "received", "Checked the HMRC summary"]);
    expect(mocks.query.mock.calls[4][0]).toBe("COMMIT");
    expect(mocks.release).toHaveBeenCalledOnce();
  });

  it("rejects resolution while the submission is running", async () => {
    mocks.query.mockResolvedValueOnce({ rows: [{ businessId: "XAIS12345678910", taxYear: "2025-26" }] })
      .mockResolvedValueOnce({ rows: [] })
      .mockResolvedValueOnce({ rows: [{ acquired: false }] });
    expect((await POST(post())).status).toBe(409);
    expect(mocks.query).toHaveBeenCalledTimes(4);
    expect(mocks.query.mock.calls[3][0]).toBe("ROLLBACK");
  });

  it("rejects unchecked, invalid and unauthenticated requests", async () => {
    vi.mocked(getAuthenticatedAppUser).mockResolvedValueOnce(null);
    expect((await POST(post())).status).toBe(401);
    expect((await POST(post({ confirm: false }))).status).toBe(400);
    expect((await POST(post({ note: " " }))).status).toBe(400);
    expect((await GET(new NextRequest(listUrl.replace("2025-26", "2025-29")))).status).toBe(400);
    expect(mocks.connect).not.toHaveBeenCalled();
    expect(mocks.poolQuery).not.toHaveBeenCalled();
  });

  it("does not allow another account's submission to be reconciled", async () => {
    mocks.query.mockResolvedValueOnce({ rows: [] });
    expect((await POST(post())).status).toBe(404);
    expect(mocks.query).toHaveBeenCalledOnce();
  });
});
