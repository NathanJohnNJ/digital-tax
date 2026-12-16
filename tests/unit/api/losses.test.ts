import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { DELETE, POST, PUT } from "@/app/api/hmrc/userRestrictedAuth/losses/route";
import { validateLossesSubmission } from "@/app/api/utils/lossesValidation";

const mocks = vi.hoisted(() => ({ auth: vi.fn(), query: vi.fn(), token: vi.fn(), mark: vi.fn() }));
vi.mock("@/lib/db", () => ({ pool: { query: mocks.query } }));
vi.mock("@/lib/digitalRecordsServer", () => ({
  getRecordUser: vi.fn(async () => {
    const user = await mocks.auth();
    return user ? { ok: true, userId: "123" } : { ok: false, response: new Response(JSON.stringify({ error: "Unauthorized" }), { status: 401 }) };
  }),
  logRecordRouteError: vi.fn(),
}));
vi.mock("@/lib/hmrcTokens", () => ({
  getCurrentHmrcAccessToken: vi.fn(async () => mocks.token()),
  markCurrentHmrcAuthorizationRequired: vi.fn(async () => mocks.mark()),
}));
vi.mock("@/app/api/utils/buildFraudPreventionHeaders", () => ({
  buildFraudPreventionHeaders: vi.fn().mockResolvedValue({ "Gov-Client-Connection-Method": "WEB_APP_VIA_SERVER" }),
}));

function request(method: "POST" | "PUT" | "DELETE", body: unknown) {
  return new NextRequest("http://localhost/api/losses", {
    method,
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
}

const base = {
  nino: "AA123456A",
  businessId: "XAIS12345678910",
  taxYear: "2025-26",
  clientData: {},
  confirm: true,
};

beforeEach(() => {
  mocks.auth.mockReset().mockResolvedValue({ id: "123" });
  mocks.query.mockReset().mockImplementation(async (sql: string) => {
    if (sql.includes("FROM public.record_businesses")) return { rows: [{ id: "owned" }] };
    if (sql.includes("FROM public.record_losses_submissions WHERE id")) return { rows: [] };
    return { rows: [] };
  });
  mocks.token.mockReset().mockResolvedValue({ ok: true, accessToken: "secret" });
  mocks.mark.mockReset();
  vi.stubGlobal("fetch", vi.fn());
});

describe("Individual Losses API v7.0 route", () => {
  it("validates the exact documented nested schema", () => {
    expect(validateLossesSubmission({
      claims: {
        carryBack: { previousYearGeneralIncome: 5000.99, earlyYearLosses: 1, terminalLosses: 2 },
        carrySideways: { currentYearGeneralIncome: 3 },
        carryForward: { currentYearLosses: 4, previousYearsLosses: 5 },
        preferenceOrder: { applyFirst: "carry-sideways" },
      },
      losses: { broughtForwardLosses: 6 },
    })).toBeNull();
    expect(validateLossesSubmission({ claims: { unknown: 1 } })).toContain("unsupported");
    expect(validateLossesSubmission({ claims: { carryForward: { currentYearLosses: -1 } } })).toContain("GBP amount");
    expect(validateLossesSubmission({})).toContain("At least one");
  });

  it("retrieves and forwards the Sandbox 404 no-data code", async () => {
    vi.mocked(fetch).mockResolvedValueOnce(Response.json({
      submittedOn: "2026-08-24T14:15:22.544Z",
      claims: { carryForward: { currentYearLosses: 500 } },
      losses: { broughtForwardLosses: 100 },
    }));
    const { confirm, ...retrieveBase } = base;
    let response = await POST(request("POST", { action: "retrieve", ...retrieveBase }));
    expect(response.status).toBe(200);
    expect(String(vi.mocked(fetch).mock.calls[0][0])).toContain("/individuals/losses/AA123456A/businesses/XAIS12345678910/loss-claims/2025-26");
    expect(vi.mocked(fetch).mock.calls[0][1]?.headers).toMatchObject({ Accept: "application/vnd.hmrc.7.0+json", Authorization: "Bearer secret" });
    vi.mocked(fetch).mockResolvedValueOnce(Response.json({ code: "MATCHING_RESOURCE_NOT_FOUND" }, { status: 404 }));
    response = await POST(request("POST", { action: "retrieve", ...retrieveBase }));
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ losses: null });
  });

  it("PUTs 204 as succeeded and DELETEs 204 as succeeded", async () => {
    vi.mocked(fetch).mockResolvedValueOnce(new Response(null, { status: 204 }));
    const put = await PUT(request("PUT", {
      submissionId: "22222222-2222-4222-8222-222222222222",
      ...base,
      losses: { unknown: 500 },
    }));
    expect(put.status).toBe(400);

    vi.mocked(fetch).mockResolvedValueOnce(new Response(null, { status: 204 }));
    const validPut = await PUT(request("PUT", {
      submissionId: "22222222-2222-4222-8222-222222222222",
      ...base,
      losses: { losses: { broughtForwardLosses: 500 }, claims: { carryForward: { currentYearLosses: 100 } } },
    }));
    expect(validPut.status).toBe(200);
    expect(vi.mocked(fetch).mock.calls.at(-1)?.[1]?.method).toBe("PUT");

    vi.mocked(fetch).mockResolvedValueOnce(new Response(null, { status: 204 }));
    const removal = await DELETE(request("DELETE", {
      submissionId: "33333333-3333-4333-8333-333333333333",
      ...base,
    }));
    expect(removal.status).toBe(200);
    expect(vi.mocked(fetch).mock.calls.at(-1)?.[1]?.method).toBe("DELETE");
  });

  it("treats 5xx and transport interruptions as unknown outcomes", async () => {
    vi.mocked(fetch).mockResolvedValueOnce(Response.json({ code: "SERVER_ERROR", message: "Failure" }, { status: 503 }));
    const response = await PUT(request("PUT", {
      submissionId: "44444444-4444-4444-8444-444444444444",
      ...base,
      losses: { claims: { carryForward: { currentYearLosses: 100 } } },
    }));
    expect(response.status).toBe(503);
    expect((await response.json()).outcome).toBe("unknown");

    vi.mocked(fetch).mockRejectedValueOnce(new Error("interrupted"));
    const transport = await PUT(request("PUT", {
      submissionId: "55555555-5555-4555-8555-555555555555",
      ...base,
      losses: { claims: { carrySideways: { currentYearGeneralIncome: 100 } } },
    }));
    expect(transport.status).toBe(502);
    expect((await transport.json()).outcome).toBe("unknown");
  });
});
