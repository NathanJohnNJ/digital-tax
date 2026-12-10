import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { NextRequest } from "next/server";
import { Pool } from "pg";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { GET, PATCH, POST } from "@/app/api/hmrc/userRestrictedAuth/annualSubmission/route";
import { POST as accountingType } from "@/app/api/records/accounting-type/route";
import { POST as quarterlySubmit } from "@/app/api/records/quarterly-submit/route";
import { POST as reconcileQuarterly } from "@/app/api/records/submissions/route";
import { POST as bsasSubmit, PATCH as reconcileBsas } from "@/app/api/records/bsas-adjustments/route";
import { bsasSummaryFingerprint } from "@/app/api/utils/bsasValidation";
import { POST as createRecord } from "@/app/api/records/route";
import { GET as getRecord, PATCH as updateRecord, DELETE as archiveRecord } from "@/app/api/records/[recordId]/route";
import { GET as recordHistory } from "@/app/api/records/[recordId]/history/route";
import { SELF_EMPLOYMENT_QUARTERLY_TOTALS_SQL } from "@/lib/selfEmploymentQuarterlyRecordsServer";
import { PROPERTY_QUARTERLY_TOTALS_SQL } from "@/lib/propertyQuarterlyRecordsServer";
import { mapSelfEmploymentQuarterlyRecords } from "@/lib/selfEmploymentQuarterlyRecords";
import { mapPropertyQuarterlyRecords } from "@/lib/propertyQuarterlyRecords";

// This suite never uses DB_CONNECTION_STRING or the running app's session.
const fixtures = vi.hoisted(() => ({
  pool: undefined as import("pg").Pool | undefined,
  userId: "",
}));
vi.mock("@/lib/db", () => ({ get pool() { return fixtures.pool; } }));
vi.mock("@/lib/appUser", () => ({
  getAuthenticatedAppUser: async () => ({ id: fixtures.userId }),
}));
vi.mock("@/lib/hmrcTokens", () => ({
  getCurrentHmrcAccessToken: async () => ({ ok: true, accessToken: "fixture-token" }),
  markCurrentHmrcAuthorizationRequired: vi.fn(),
}));
vi.mock("@/app/api/utils/buildFraudPreventionHeaders", () => ({
  buildFraudPreventionHeaders: async () => ({}),
}));

const enabled = process.env.RUN_LOCAL_DB_TESTS === "true";
const suite = enabled ? describe : describe.skip;
const businessId = "XAIS12345678910";
const year = "2025-26";
const authIds = [`local-fixture-${randomUUID()}`, `local-fixture-${randomUUID()}`];
const businesses = [randomUUID(), randomUUID(), randomUUID(), randomUUID()];
const userIds: string[] = [];
let created = false;

function localPool(): Pool {
  // Capture status without printing it: it may contain local credentials.
  let status: string;
  try {
    status = execFileSync("./node_modules/.bin/supabase", ["status", "-o", "env"], {
      encoding: "utf8", timeout: 20_000, stdio: ["ignore", "pipe", "pipe"],
    });
  } catch {
    throw new Error("Unable to read local Supabase status");
  }
  const rawUrl = /^DB_URL="?([^"\r\n]+)"?$/m.exec(status)?.[1];
  if (!rawUrl) throw new Error("Local Supabase status did not provide a DB URL");
  let url: URL;
  try { url = new URL(rawUrl); } catch { throw new Error("Invalid local Supabase DB URL"); }
  if (url.protocol !== "postgresql:" || url.hostname !== "127.0.0.1" || url.port !== "54322"
    || url.pathname !== "/postgres" || url.search || url.hash) {
    throw new Error("Refusing database target: expected local Supabase 127.0.0.1:54322/postgres");
  }
  // Explicit connection settings prevent PGHOST, URL query parameters, or a
  // project DB_CONNECTION_STRING from redirecting the fixture connection.
  return new Pool({
    host: "127.0.0.1", port: 54322, database: "postgres",
    user: decodeURIComponent(url.username), password: decodeURIComponent(url.password),
    ssl: false, max: 8, connectionTimeoutMillis: 5000, statement_timeout: 5000,
    application_name: "isolated_annual_fixture_tests",
  });
}

function submit(id: string) {
  return new NextRequest("http://localhost/api/annual", {
    method: "POST",
    body: JSON.stringify({
      action: "submit", clientData: {}, nino: "AA123456A", businessId, taxYear: year,
      annualSubmission: { adjustments: { basisAdjustment: 10 } }, submissionId: id, confirm: true,
    }),
  });
}

function reconcile(id: string) {
  return new NextRequest("http://localhost/api/annual", {
    method: "PATCH",
    body: JSON.stringify({ submissionId: id, decision: "not-received", note: "Fixture check", confirm: true }),
  });
}

function history() {
  return new NextRequest(`http://localhost/api/annual?businessId=${businessId}&taxYear=${year}`);
}

function accountingUpdate() {
  return new NextRequest("http://localhost/api/records/accounting-type", {
    method: "POST",
    body: JSON.stringify({
      action: "update", clientData: {}, nino: "AA123456A", businessId, taxYear: year,
      submissionId: randomUUID(), accountingType: "CASH", note: "Fixture check", confirm: true,
    }),
  });
}

suite("local isolated annual submission database fixtures", () => {
  beforeAll(async () => {
    fixtures.pool = localPool();
    const client = await fixtures.pool.connect();
    try {
      await client.query("BEGIN");
      for (let i = 0; i < authIds.length; i++) {
        const user = await client.query<{ id: string }>(
          "INSERT INTO public.users (auth_id, name) VALUES ($1, $2) RETURNING id",
          [authIds[i], "Disposable local fixture"],
        );
        userIds.push(user.rows[0].id);
        await client.query(
          `INSERT INTO public.record_businesses (id, user_id, hmrc_business_id, type_of_business)
           VALUES ($1, $2, $3, 'self-employment')`,
          [businesses[i], userIds[i], businessId],
        );
      }
      for (const [index, type, hmrcId] of [
        [2, 'uk-property', 'XAIS12345678911'],
        [3, 'foreign-property', 'XAIS12345678912'],
      ] as const) {
        await client.query(
          `INSERT INTO public.record_businesses (id, user_id, hmrc_business_id, type_of_business)
           VALUES ($1, $2, $3, $4)`, [businesses[index], userIds[0], hmrcId, type],
        );
      }
      await client.query("COMMIT");
      created = true;
    } catch (error) {
      await client.query("ROLLBACK");
      throw error;
    } finally {
      client.release();
    }
  }, 30_000);

  beforeEach(() => {
    fixtures.userId = userIds[0];
    // Fail closed: no test in this suite can make a real HMRC request.
    vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new Error("Unexpected network request")));
  });

  afterEach(() => vi.unstubAllGlobals());

  afterAll(async () => {
    if (!fixtures.pool) return;
    try {
      if (created) {
        const client = await fixtures.pool.connect();
        try {
          await client.query("BEGIN");
          await client.query(
            "DELETE FROM public.record_annual_submissions WHERE record_business_id = ANY($1::uuid[]) AND user_id = ANY($2::bigint[])",
            [businesses, userIds],
          );
          await client.query(
            "DELETE FROM public.record_accounting_type_submissions WHERE record_business_id = ANY($1::uuid[]) AND user_id = ANY($2::bigint[])",
            [businesses, userIds],
          );
          await client.query(
            "DELETE FROM public.bsas_adjustment_submissions WHERE record_business_id = ANY($1::uuid[]) AND user_id = ANY($2::bigint[])",
            [businesses, userIds],
          );
          await client.query(
            `DELETE FROM public.record_submission_items WHERE user_id = ANY($1::bigint[])
             AND submission_id IN (SELECT id FROM public.record_submission_snapshots WHERE record_business_id = ANY($2::uuid[]) AND user_id = ANY($1::bigint[]))`,
            [userIds, businesses],
          );
          await client.query(
            "DELETE FROM public.record_submission_snapshots WHERE record_business_id = ANY($1::uuid[]) AND user_id = ANY($2::bigint[])",
            [businesses, userIds],
          );
          await client.query(
            `DELETE FROM public.digital_record_history WHERE user_id = ANY($1::bigint[])
             AND digital_record_id IN (SELECT id FROM public.digital_records WHERE user_id = ANY($1::bigint[]) AND record_business_id = ANY($2::uuid[]))`,
            [userIds, businesses],
          );
          await client.query(
            "DELETE FROM public.digital_records WHERE user_id = ANY($1::bigint[]) AND record_business_id = ANY($2::uuid[])",
            [userIds, businesses],
          );
          await client.query(
            "DELETE FROM public.record_businesses WHERE id = ANY($1::uuid[]) AND user_id = ANY($2::bigint[])",
            [businesses, userIds],
          );
          await client.query("DELETE FROM public.users WHERE id = ANY($1::bigint[]) AND auth_id = ANY($2::text[])", [userIds, authIds]);
          await client.query("COMMIT");
        } catch (error) {
          await client.query("ROLLBACK");
          throw error;
        } finally {
          client.release();
        }
        const remaining = await fixtures.pool.query("SELECT count(*)::int AS n FROM public.users WHERE auth_id = ANY($1::text[])", [authIds]);
        expect(remaining.rows[0].n).toBe(0);
      }
    } finally {
      await fixtures.pool.end();
    }
  }, 30_000);

  it("enforces composite business ownership and denies API-role table access", async () => {
    await expect(fixtures.pool!.query(
      `INSERT INTO public.record_annual_submissions
       (id, user_id, record_business_id, tax_year, payload, request_key)
       VALUES ($1, $2, $3, $4, '{}'::jsonb, $5)`,
      [randomUUID(), userIds[1], businesses[0], year, "a".repeat(64)],
    )).rejects.toMatchObject({ code: "23503" });
    for (const role of ["anon", "authenticated"]) {
      const client = await fixtures.pool!.connect();
      try {
        await client.query("BEGIN");
        // The role is a fixed test constant, never user-provided SQL.
        await client.query(`SET LOCAL ROLE ${role}`);
        await expect(client.query("SELECT id FROM public.record_annual_submissions LIMIT 1"))
          .rejects.toMatchObject({ code: "42501" });
      } finally {
        await client.query("ROLLBACK");
        client.release();
      }
    }
  });

  it("persists record history, isolates owners, and serializes conflicting edits", async () => {
    const created = await createRecord(new NextRequest("http://localhost/api/records", {
      method: "POST", body: JSON.stringify({
        recordBusinessId: businesses[0], recordDate: "2025-04-08", recordType: "income",
        category: "turnover", description: "Local test", sourceAmount: "100.00",
        sourceCurrency: "GBP", amountGbp: "100.00",
      }),
    }));
    expect(created.status).toBe(201);
    const record = (await created.json()).record;
    expect(record.recordDate).toBe("2025-04-08");
    const context = { params: Promise.resolve({ recordId: record.id as string }) };
    const get = () => new NextRequest("http://localhost/api/records/test");
    fixtures.userId = userIds[1];
    expect((await getRecord(get(), context)).status).toBe(404);
    expect((await recordHistory(get(), context)).status).toBe(404);
    fixtures.userId = userIds[0];
    const patch = (description: string) => new NextRequest("http://localhost/api/records/test", {
      method: "PATCH", headers: { "If-Match": '"1"' }, body: JSON.stringify({ description }),
    });
    const edits = await Promise.all([updateRecord(patch("First edit"), context), updateRecord(patch("Second edit"), context)]);
    expect(edits.map((item) => item.status).sort()).toEqual([200, 412]);
    expect(edits.find((item) => item.status === 200)?.headers.get("etag")).toBe('"2"');
    const beforeArchive = await recordHistory(get(), context);
    expect((await beforeArchive.json()).history.map((item: { action: string }) => item.action))
      .toEqual(["updated", "created"]);
    const archived = await archiveRecord(new NextRequest("http://localhost/api/records/test", {
      method: "DELETE", headers: { "If-Match": '"2"' },
    }), context);
    expect(archived.status).toBe(204);
    expect((await getRecord(get(), context)).status).toBe(404);
    const afterArchive = await recordHistory(get(), context);
    expect((await afterArchive.json()).history.map((item: { action: string }) => item.action))
      .toEqual(["archived", "updated", "created"]);
    expect(fetch).not.toHaveBeenCalled();
  });

  it("preserves exchange-rate dates when editing a foreign-currency record", async () => {
    const created = await createRecord(new NextRequest("http://localhost/api/records", {
      method: "POST", body: JSON.stringify({
        recordBusinessId: businesses[0], recordDate: "2025-04-08", recordType: "income",
        category: "turnover", description: "Local FX test", sourceAmount: "100.00",
        sourceCurrency: "EUR", amountGbp: "85.00", exchangeRate: "0.85",
        exchangeRateDate: "2025-04-08", exchangeRateSource: "Local fixture",
      }),
    }));
    expect(created.status).toBe(201);
    const record = (await created.json()).record;
    expect(record.exchangeRateDate).toBe("2025-04-08");
    const edited = await updateRecord(new NextRequest("http://localhost/api/records/test", {
      method: "PATCH", headers: { "If-Match": '"1"' }, body: JSON.stringify({ description: "Updated FX test" }),
    }), { params: Promise.resolve({ recordId: record.id as string }) });
    expect(edited.status).toBe(200);
    expect((await edited.json()).record.exchangeRateDate).toBe("2025-04-08");
    expect(fetch).not.toHaveBeenCalled();
  });

  it("aggregates every category from isolated transaction rows for all three business types", async () => {
    const selfIncome = ["turnover", "other"];
    const selfExpenses = ["costOfGoods", "paymentsToSubcontractors", "wagesAndStaffCosts", "carVanTravelExpenses",
      "premisesRunningCosts", "maintenanceCosts", "adminCosts", "businessEntertainmentCosts", "advertisingCosts",
      "interestOnBankOtherLoans", "financeCharges", "irrecoverableDebts", "professionalFees", "depreciation", "otherExpenses"];
    const propertyExpenses = ["premisesRunningCosts", "repairsAndMaintenance", "financialCosts", "professionalFees",
      "costOfServices", "travelCosts", "other", "residentialFinancialCost"];
    const cases = [
      { index: 0, hmrcId: businessId, type: "self-employment", income: selfIncome, expenses: selfExpenses },
      { index: 2, hmrcId: "XAIS12345678911", type: "uk-property", income: ["periodAmount", "otherIncome", "premiumsOfLeaseGrant", "reversePremiums"], expenses: propertyExpenses },
      { index: 3, hmrcId: "XAIS12345678912", type: "foreign-property", income: ["rentIncome", "premiumsOfLeaseGrant", "otherPropertyIncome"], expenses: propertyExpenses },
    ] as const;
    const propertyIds = ["8e8b8450-dc1b-4360-8109-7067337b42cb", "99999999-9999-4999-8999-999999999999"];
    const date = "2025-11-01";
    const client = await fixtures.pool!.connect();
    try {
      await client.query("BEGIN");
      for (const item of cases) {
        for (const [kind, fields] of [["income", item.income], ["expense", item.expenses]] as const) {
          for (const field of fields) {
            for (const [index, value] of ["0.10", "0.20"].entries()) {
              await client.query(`INSERT INTO public.digital_records
                (user_id, record_business_id, record_date, record_type, category, source_amount, amount_gbp, foreign_property_id, foreign_property_country_code)
                VALUES ($1, $2, $3, $4, $5, $6, $6, $7, $8)`,
              [userIds[0], businesses[item.index], date, kind, field, value,
                item.type === "foreign-property" ? propertyIds[index] : null, item.type === "foreign-property" ? "FRA" : null]);
              if (item.type === "foreign-property") {
                await client.query(`INSERT INTO public.digital_records
                  (user_id, record_business_id, record_date, record_type, category, source_amount, amount_gbp, foreign_property_id, foreign_property_country_code)
                  VALUES ($1, $2, '2026-11-01', $3, $4, $5, $5, $6, 'FRA')`,
                [userIds[0], businesses[item.index], kind, field, value, propertyIds[index]]);
              }
            }
          }
        }
        // Archived and out-of-period rows must not affect any category.
        await client.query(`INSERT INTO public.digital_records
          (user_id, record_business_id, record_date, record_type, category, source_amount, amount_gbp, archived_at)
          VALUES ($1, $2, $3, 'income', $4, 99, 99, now()), ($1, $2, '2025-11-02', 'income', $4, 99, 99, NULL)`,
        [userIds[0], businesses[item.index], date, item.income[0]]);
        const sql = item.type === "self-employment" ? SELF_EMPLOYMENT_QUARTERLY_TOTALS_SQL : PROPERTY_QUARTERLY_TOTALS_SQL;
        const params = [userIds[0], item.hmrcId, date, date, ...(item.type === "self-employment" ? [] : [item.type])];
        const rows = (await client.query(sql, params)).rows;
        const mapped = item.type === "self-employment"
          ? mapSelfEmploymentQuarterlyRecords(businesses[item.index], date, date, rows, { startYear: 2025, adjustments: [] })
          : mapPropertyQuarterlyRecords(businesses[item.index], item.type, 2025, date, date, rows, []);
        expect(mapped.ok).toBe(true);
        if (!mapped.ok) continue;
        const entry = item.type === "self-employment" ? mapped.payload : item.type === "uk-property"
          ? mapped.payload.ukProperty : (mapped.payload.foreignProperty as unknown[])[0];
        const income = item.type === "self-employment" ? (entry as Record<string, unknown>).periodIncome : (entry as Record<string, unknown>).income;
        const expenses = item.type === "self-employment" ? (entry as Record<string, unknown>).periodExpenses : (entry as Record<string, unknown>).expenses;
        for (const field of item.income) expect(income).toHaveProperty(field, field === "rentIncome" ? { rentAmount: 0.3 } : 0.3);
        for (const field of item.expenses) expect(expenses).toHaveProperty(field, 0.3);
        expect((await client.query(sql, [userIds[1], item.hmrcId, date, date, ...(item.type === "self-employment" ? [] : [item.type])])).rows).toEqual(
          item.type === "self-employment" ? [expect.objectContaining({ recordType: null, category: null })] : [],
        );
        if (item.type === "foreign-property") {
          const laterRows = (await client.query(sql, [userIds[0], item.hmrcId, "2026-11-01", "2026-11-01", item.type])).rows;
          const later = mapPropertyQuarterlyRecords(businesses[item.index], item.type, 2026, "2026-11-01", "2026-11-01", laterRows, []);
          expect(later.ok).toBe(true);
          if (later.ok) {
            const groups = later.payload.foreignProperty as { propertyId: string; income: Record<string, unknown>; expenses: Record<string, unknown> }[];
            expect(groups.map((group) => group.propertyId)).toEqual(propertyIds);
            for (const [index, group] of groups.entries()) {
              const value = index === 0 ? 0.1 : 0.2;
              for (const field of item.income) expect(group.income).toHaveProperty(field, field === "rentIncome" ? { rentAmount: value } : value);
              for (const field of item.expenses) expect(group.expenses).toHaveProperty(field, value);
            }
          }
        }
      }
      expect(fetch).not.toHaveBeenCalled();
    } finally {
      await client.query("ROLLBACK");
      client.release();
    }
  });

  it("serializes the same business/year, isolates history, and retries idempotently", async () => {
    const submissionId = randomUUID();
    let unblock!: (response: Response) => void;
    let entered!: () => void;
    const inFetch = new Promise<void>((resolve) => { entered = resolve; });
    vi.mocked(fetch).mockImplementationOnce(() => {
      entered();
      return new Promise<Response>((resolve) => { unblock = resolve; });
    });
    const first = POST(submit(submissionId));
    try {
      await Promise.race([
        inFetch,
        first.then(() => { throw new Error("Submission finished before reaching mock fetch"); }),
        new Promise<never>((_, reject) => setTimeout(() => reject(new Error("Mock fetch not reached")), 5000)),
      ]);
      const pending = await fixtures.pool!.query(
        "SELECT outcome, payload FROM public.record_annual_submissions WHERE id = $1 AND user_id = $2",
        [submissionId, userIds[0]],
      );
      expect(pending.rows).toEqual([{ outcome: "pending", payload: { adjustments: { basisAdjustment: 10 } } }]);
      expect((await POST(submit(randomUUID()))).status).toBe(409);
      expect((await accountingType(accountingUpdate())).status).toBe(409);
      expect(fetch).toHaveBeenCalledTimes(1);

      fixtures.userId = userIds[1];
      expect(await (await GET(history())).json()).toEqual({ submissions: [] });
      expect((await PATCH(reconcile(submissionId))).status).toBe(404);
      vi.mocked(fetch).mockResolvedValueOnce(new Response(null, { status: 204 }));
      expect((await POST(submit(randomUUID()))).status).toBe(200);
      expect(fetch).toHaveBeenCalledTimes(2);
      fixtures.userId = userIds[0];
    } finally {
      unblock?.(new Response(null, { status: 204 }));
      await first;
    }
    expect((await first).status).toBe(200);
    expect(await (await POST(submit(submissionId))).json()).toMatchObject({ success: true, previouslySubmitted: true });
    expect(fetch).toHaveBeenCalledTimes(2);
    const list = await (await GET(history())).json();
    expect(list.submissions).toEqual(expect.arrayContaining([expect.objectContaining({ submissionId, outcome: "succeeded", hmrcStatus: 204 })]));
  }, 15_000);

  it("persists an unknown outcome and blocks a retry until owner reconciliation", async () => {
    const submissionId = randomUUID();
    vi.mocked(fetch).mockRejectedValueOnce(new Error("fixture transport failure"));
    expect((await POST(submit(submissionId))).status).toBe(502);
    const result = await fixtures.pool!.query(
      "SELECT outcome FROM public.record_annual_submissions WHERE id = $1 AND user_id = $2",
      [submissionId, userIds[0]],
    );
    expect(result.rows).toEqual([{ outcome: "unknown" }]);
    expect((await POST(submit(randomUUID()))).status).toBe(409);
    expect((await accountingType(accountingUpdate())).status).toBe(409);
    expect(fetch).toHaveBeenCalledTimes(1);
    expect((await PATCH(reconcile(submissionId))).status).toBe(200);
    expect((await PATCH(reconcile(submissionId))).status).toBe(409);
    vi.mocked(fetch).mockResolvedValueOnce(new Response(null, { status: 204 }));
    expect((await accountingType(accountingUpdate())).status).toBe(200);
    vi.mocked(fetch).mockResolvedValueOnce(new Response(null, { status: 204 }));
    expect((await POST(submit(randomUUID()))).status).toBe(200);
    expect(fetch).toHaveBeenCalledTimes(3);
  });

  it("allows checked-received quarterly evidence for BSAS only after independently matching HMRC's current payload", async () => {
    const fromDate = "2025-04-06", toDate = "2026-04-05";
    const rows = (await fixtures.pool!.query(SELF_EMPLOYMENT_QUARTERLY_TOTALS_SQL, [userIds[0], businessId, fromDate, toDate])).rows;
    const mapped = mapSelfEmploymentQuarterlyRecords(businesses[0], fromDate, toDate, rows, { startYear: 2025, adjustments: [] });
    expect(mapped.ok).toBe(true);
    if (!mapped.ok) throw new Error(mapped.error);
    const submissionId = randomUUID();
    const quarterly = (id: string) => new NextRequest("http://localhost/api/records/quarterly-submit", {
      method: "POST", body: JSON.stringify({ submissionId: id, fingerprint: mapped.fingerprint, nino: "AA123456A",
        businessId, taxYear: year, fromDate, toDate, clientData: {}, confirm: true }),
    });
    const check = () => new NextRequest("http://localhost/api/records/submissions", {
      method: "POST", body: JSON.stringify({ submissionId, decision: "received", note: "Independent fixture evidence", confirm: true }),
    });
    vi.mocked(fetch).mockRejectedValueOnce(new Error("Fixture transport failure"));
    expect((await quarterlySubmit(quarterly(submissionId))).status).toBe(502);
    expect((await quarterlySubmit(quarterly(randomUUID()))).status).toBe(409);
    expect((await POST(submit(randomUUID()))).status).toBe(409);
    expect(fetch).toHaveBeenCalledTimes(1);
    fixtures.userId = userIds[1];
    expect((await reconcileQuarterly(check())).status).toBe(404);
    fixtures.userId = userIds[0];
    expect((await reconcileQuarterly(check())).status).toBe(200);
    expect((await reconcileQuarterly(check())).status).toBe(409);
    const stored = await fixtures.pool!.query("SELECT outcome, hmrc_response->'reconciliation'->>'decision' AS decision FROM public.record_submission_snapshots WHERE id = $1 AND user_id = $2", [submissionId, userIds[0]]);
    expect(stored.rows).toEqual([{ outcome: "unknown", decision: "received" }]);
    expect((await quarterlySubmit(quarterly(submissionId))).status).toBe(409);

    const calculationId = "717f3a7a-db8e-11e9-8a34-2a2ae2dbcce4";
    const summary = { metadata: { calculationId, nino: "AA123456A", taxYear: year,
      requestedDateTime: "2026-04-06T00:00:00Z", summaryStatus: "valid" },
      inputs: { businessId, submissionPeriod: { startDate: fromDate, endDate: toDate } },
      adjustableSummaryCalculation: { totalIncome: 85 } };
    const adjustmentId = randomUUID();
    const adjustment = () => new NextRequest("http://localhost/api/records/bsas-adjustments", { method: "POST",
      body: JSON.stringify({ submissionId: adjustmentId, quarterlySubmissionId: submissionId,
        summaryFingerprint: bsasSummaryFingerprint(summary), nino: "AA123456A", businessId, businessType: "self-employment",
        taxYear: year, calculationId, accountingBasis: "traditional", zeroAdjustments: false,
        lines: [{ group: "self", section: "expenses", field: "adminCosts", amount: "-10.00", reason: "accounting", explanation: "Fixture adjustment" }],
        confirm: true, clientData: {} }) });
    const mockReads = (payload: unknown, source = summary) => vi.mocked(fetch).mockResolvedValueOnce(Response.json(source))
      .mockResolvedValueOnce(Response.json({ accountingType: "ACCRUAL" })).mockResolvedValueOnce(Response.json(payload));
    mockReads({ ...mapped.payload, periodIncome: { turnover: 999 } });
    expect((await bsasSubmit(adjustment())).status).toBe(409);
    expect(fetch).toHaveBeenCalledTimes(4);
    mockReads(mapped.payload).mockResolvedValueOnce(new Response(null, { status: 200 }));
    expect((await bsasSubmit(adjustment())).status).toBe(200);
    expect(fetch).toHaveBeenCalledTimes(8);
    expect(vi.mocked(fetch).mock.calls[7][1]?.method).toBe("POST");
    expect((await fixtures.pool!.query("SELECT outcome FROM public.record_submission_snapshots WHERE id = $1 AND user_id = $2", [submissionId, userIds[0]])).rows)
      .toEqual([{ outcome: "unknown" }]);
    expect((await bsasSubmit(adjustment())).status).toBe(200);
    expect(fetch).toHaveBeenCalledTimes(8);

    const otherCalculation = "7f8e9d8c-db8e-41e9-8a34-2a2ae2dbcce4";
    const otherSummary = { ...summary, metadata: { ...summary.metadata, calculationId: otherCalculation } };
    const uncertainId = randomUUID();
    const uncertainAdjustment = (id: string) => new NextRequest("http://localhost/api/records/bsas-adjustments", { method: "POST",
      body: JSON.stringify({ submissionId: id, quarterlySubmissionId: submissionId,
        summaryFingerprint: bsasSummaryFingerprint(otherSummary), nino: "AA123456A", businessId, businessType: "self-employment",
        taxYear: year, calculationId: otherCalculation, accountingBasis: "traditional", zeroAdjustments: false,
        lines: [{ group: "self", section: "expenses", field: "adminCosts", amount: "-10.00", reason: "accounting", explanation: "Fixture adjustment" }],
        confirm: true, clientData: {} }) });
    mockReads(mapped.payload, otherSummary).mockRejectedValueOnce(new Error("Fixture transport failure"));
    expect((await bsasSubmit(uncertainAdjustment(uncertainId))).status).toBe(502);
    expect((await fixtures.pool!.query("SELECT outcome FROM public.bsas_adjustment_submissions WHERE id = $1 AND user_id = $2", [uncertainId, userIds[0]])).rows)
      .toEqual([{ outcome: "unknown" }]);
    expect((await quarterlySubmit(quarterly(randomUUID()))).status).toBe(409);
    expect((await POST(submit(randomUUID()))).status).toBe(409);
    expect((await bsasSubmit(uncertainAdjustment(uncertainId))).status).toBe(409);
    expect(fetch).toHaveBeenCalledTimes(12);
    const checkBsas = () => new NextRequest("http://localhost/api/records/bsas-adjustments", { method: "PATCH",
      body: JSON.stringify({ submissionId: uncertainId, decision: "received", note: "Independent fixture evidence", confirm: true }) });
    fixtures.userId = userIds[1];
    expect((await reconcileBsas(checkBsas())).status).toBe(404);
    fixtures.userId = userIds[0];
    expect((await reconcileBsas(checkBsas())).status).toBe(200);
    expect((await reconcileBsas(checkBsas())).status).toBe(409);
    expect((await fixtures.pool!.query("SELECT outcome, hmrc_response->'reconciliation'->>'decision' AS decision FROM public.bsas_adjustment_submissions WHERE id = $1 AND user_id = $2", [uncertainId, userIds[0]])).rows)
      .toEqual([{ outcome: "unknown", decision: "received" }]);
    mockReads(mapped.payload, otherSummary);
    expect((await bsasSubmit(uncertainAdjustment(randomUUID()))).status).toBe(409);
    expect(fetch).toHaveBeenCalledTimes(15);
  });

  it("does not use a quarterly attempt checked as not received as a BSAS source", async () => {
    fixtures.userId = userIds[1];
    const id = randomUUID();
    const fromDate = "2025-04-06", toDate = "2026-04-05";
    const payload = { periodDates: { periodStartDate: fromDate, periodEndDate: toDate }, periodIncome: { turnover: 100 } };
    await fixtures.pool!.query(`INSERT INTO public.record_submission_snapshots
      (id, user_id, record_business_id, tax_year, period_start, period_end, payload, outcome, hmrc_response)
      VALUES ($1, $2, $3, $4, $5, $6, $7::jsonb, 'unknown', $8::jsonb)`,
    [id, userIds[1], businesses[1], year, fromDate, toDate, JSON.stringify(payload),
      JSON.stringify({ reconciliation: { decision: "not-received", note: "Fixture check" } })]);
    const calculationId = "717f3a7a-db8e-11e9-8a34-2a2ae2dbcce4";
    const summary = { metadata: { calculationId, nino: "AA123456A", taxYear: year, requestedDateTime: "2026-04-06T00:00:00Z", summaryStatus: "valid" },
      inputs: { businessId, submissionPeriod: { startDate: fromDate, endDate: toDate } }, adjustableSummaryCalculation: { totalIncome: 100 } };
    vi.mocked(fetch).mockResolvedValueOnce(Response.json(summary)).mockResolvedValueOnce(Response.json({ accountingType: "CASH" }))
      .mockResolvedValueOnce(Response.json(payload));
    const response = await bsasSubmit(new NextRequest("http://localhost/api/records/bsas-adjustments", { method: "POST",
      body: JSON.stringify({ submissionId: randomUUID(), quarterlySubmissionId: id, summaryFingerprint: bsasSummaryFingerprint(summary),
        nino: "AA123456A", businessId, businessType: "self-employment", taxYear: year, calculationId, accountingBasis: "cash",
        zeroAdjustments: true, lines: [], confirm: true, clientData: {} }) }));
    expect(response.status).toBe(409);
    expect(fetch).toHaveBeenCalledTimes(3);
  });

  it.each([
    ['uk-property', 'XAIS12345678911', { ukProperty: { adjustments: { nonResidentLandlord: false } } }],
    ['foreign-property', 'XAIS12345678912', { foreignProperty: [{ countryCode: 'FRA', adjustments: { balancingCharge: 1 } }] }],
  ])('persists and reconciles %s annual outcomes in isolated fixtures', async (businessType, hmrcId, annualSubmission) => {
    const submissionId = randomUUID();
    const makeRequest = (id: string) => new NextRequest('http://localhost/api/annual', {
      method: 'POST', body: JSON.stringify({ action: 'submit', nino: 'AA123456A', businessId: hmrcId,
        businessType, taxYear: year, clientData: {}, annualSubmission, submissionId: id, confirm: true }),
    });
    vi.mocked(fetch).mockRejectedValueOnce(new Error('fixture transport failure'));
    expect((await POST(makeRequest(submissionId))).status).toBe(502);
    const stored = await fixtures.pool!.query(
      'SELECT outcome, payload FROM public.record_annual_submissions WHERE id = $1 AND user_id = $2', [submissionId, userIds[0]],
    );
    expect(stored.rows).toEqual([{ outcome: 'unknown', payload: annualSubmission }]);
    expect((await POST(makeRequest(randomUUID()))).status).toBe(409);
    fixtures.userId = userIds[1];
    expect((await PATCH(reconcile(submissionId))).status).toBe(404);
    fixtures.userId = userIds[0];
    expect((await PATCH(reconcile(submissionId))).status).toBe(200);
    const next = randomUUID();
    vi.mocked(fetch).mockResolvedValueOnce(new Response(null, { status: 200 }));
    expect((await POST(makeRequest(next))).status).toBe(200);
    expect(await (await POST(makeRequest(next))).json()).toMatchObject({ success: true, previouslySubmitted: true });
    expect(fetch).toHaveBeenCalledTimes(2);
    const list = await (await GET(new NextRequest(`http://localhost/api/annual?businessId=${hmrcId}&taxYear=${year}`))).json();
    expect(list.submissions).toEqual(expect.arrayContaining([
      expect.objectContaining({ submissionId, outcome: 'unknown', reconciliation: expect.objectContaining({ decision: 'not-received' }) }),
      expect.objectContaining({ submissionId: next, outcome: 'succeeded', hmrcStatus: 200 }),
    ]));
  });

  it('shares the property annual lock with the accounting-type route', async () => {
    const hmrcId = 'XAIS12345678911';
    const annual = new NextRequest('http://localhost/api/annual', {
      method: 'POST', body: JSON.stringify({ action: 'submit', nino: 'AA123456A', businessId: hmrcId,
        businessType: 'uk-property', taxYear: year, clientData: {},
        annualSubmission: { ukProperty: { adjustments: { nonResidentLandlord: false } } }, submissionId: randomUUID(), confirm: true }),
    });
    let unblock!: (response: Response) => void;
    let entered!: () => void;
    const inFetch = new Promise<void>((resolve) => { entered = resolve; });
    vi.mocked(fetch).mockImplementationOnce(() => { entered(); return new Promise<Response>((resolve) => { unblock = resolve; }); });
    const pending = POST(annual);
    try {
      await Promise.race([
        inFetch,
        pending.then(() => { throw new Error('Property submission finished before mock fetch'); }),
        new Promise<never>((_, reject) => setTimeout(() => reject(new Error('Mock fetch not reached')), 5000)),
      ]);
      const accounting = new NextRequest('http://localhost/api/records/accounting-type', {
        method: 'POST', body: JSON.stringify({ action: 'update', clientData: {}, nino: 'AA123456A',
          businessId: hmrcId, taxYear: year, submissionId: randomUUID(), accountingType: 'CASH',
          note: 'Fixture check', confirm: true }),
      });
      expect((await accountingType(accounting)).status).toBe(409);
      expect(fetch).toHaveBeenCalledTimes(1);
    } finally {
      unblock?.(new Response(null, { status: 200 }));
      await pending;
    }
    expect((await pending).status).toBe(200);
  }, 15_000);
});
