import { describe, expect, it } from "vitest";
import { mapSelfEmploymentQuarterlyRecords, parseQuarterlyAdjustments } from "@/lib/selfEmploymentQuarterlyRecords";

const dates = ["business", "2025-04-06", "2025-07-05"] as const;
const row = (recordType: string, category: string, amountGbp: string, recordVersions = "id:1") => ({
  recordType, category, amountGbp, recordCount: "1", recordVersions,
});

describe("self-employment cumulative record mapping", () => {
  it("maps unadjusted itemised income and expenses without inferring tax treatment", () => {
    const result = mapSelfEmploymentQuarterlyRecords(...dates, [
      row("income", "turnover", "100.25"),
      row("expense", "adminCosts", "-0.10"),
      row("expense", "businessEntertainmentCosts", "3.00"),
    ]);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.payload).toMatchObject({
      periodDates: { periodStartDate: "2025-04-06", periodEndDate: "2025-07-05" },
      periodIncome: { turnover: 100.25, other: 0 },
      periodExpenses: { adminCosts: -0.1, businessEntertainmentCosts: 3, costOfGoods: 0 },
    });
    expect(result.payload).not.toHaveProperty("periodDisallowableExpenses");
    expect(result.fingerprint).toMatch(/^[a-f0-9]{64}$/);
  });

  it("supports an empty update and does not invent withheld tax", () => {
    const result = mapSelfEmploymentQuarterlyRecords(...dates, [{
      recordType: null, category: null, amountGbp: "0", recordCount: "0", recordVersions: null,
    }]);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.payload.periodIncome).toEqual({ turnover: 0, other: 0 });
    expect(Object.values(result.payload.periodExpenses as Record<string, number>).every((value) => value === 0)).toBe(true);
  });

  it("binds the fingerprint to record versions, values, business and range", () => {
    const input = [row("expense", "adminCosts", "0.30"), row("income", "turnover", "1.00")];
    const first = mapSelfEmploymentQuarterlyRecords(...dates, input);
    const reordered = mapSelfEmploymentQuarterlyRecords(...dates, [...input].reverse());
    const changed = mapSelfEmploymentQuarterlyRecords(...dates, [
      row("expense", "adminCosts", "0.30", "id:2"), input[1],
    ]);
    const otherBusiness = mapSelfEmploymentQuarterlyRecords("other", dates[1], dates[2], input);
    expect(first.ok && reordered.ok && first.fingerprint).toBe(reordered.ok && reordered.fingerprint);
    expect(first.ok && first.fingerprint).not.toBe(changed.ok && changed.fingerprint);
    expect(first.ok && first.fingerprint).not.toBe(otherBusiness.ok && otherBusiness.fingerprint);
  });

  it.each([
    [row("income", "turnover", "-0.01")],
    [row("expense", "adminCosts", "100000000000.00")],
    [row("expense", "adminCosts", "0.001")],
    [row("expense", "residentialFinancialCost", "1.00")],
    [row("expense", "adminCosts", "1.00"), row("expense", "adminCosts", "2.00")],
    [{ ...row("income", "turnover", "1.00"), recordVersions: null }],
  ])("rejects totals that cannot be safely mapped: %o", (...rows) => {
    expect(mapSelfEmploymentQuarterlyRecords(...dates, rows).ok).toBe(false);
  });

  it("applies explained per-category deltas in pence, including disallowable and non-CIS withheld tax", () => {
    const parsed = parseQuarterlyAdjustments([
      { section: "expense", category: "adminCosts", amount: "-0.20", explanation: "Mixed use adjustment" },
      { section: "disallowable", category: "adminCosts", amount: "0.10", explanation: "Private share" },
      { section: "income", category: "taxTakenOffTradingIncome", amount: "1.25", explanation: "Tax statement" },
    ], 2025);
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;
    const result = mapSelfEmploymentQuarterlyRecords(...dates, [row("expense", "adminCosts", "0.30")], { startYear: 2025, adjustments: parsed.adjustments });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.payload).toMatchObject({
      periodIncome: { taxTakenOffTradingIncome: 1.25 },
      periodExpenses: { adminCosts: 0.1 },
      periodDisallowableExpenses: { adminCostsDisallowable: 0.1 },
    });
    const plain = mapSelfEmploymentQuarterlyRecords(...dates, [row("expense", "adminCosts", "0.30")]);
    expect(plain.ok && plain.fingerprint).not.toEqual(result.fingerprint);
    const changedNote = mapSelfEmploymentQuarterlyRecords(...dates, [row("expense", "adminCosts", "0.30")], {
      startYear: 2025, adjustments: parsed.adjustments.map((item) => ({ ...item, explanation: `${item.explanation}!` })),
    });
    expect(changedNote.ok && changedNote.fingerprint).not.toEqual(result.fingerprint);
  });
  it("rejects duplicate, unreasoned, zero, unsupported and non-numeric adjustment lines", () => {
    const valid = { section: "expense", category: "adminCosts", amount: "-1.00", explanation: "Correction" };
    for (const lines of [
      [valid, valid], [{ ...valid, explanation: " " }], [{ ...valid, amount: "0" }],
      [{ ...valid, category: "consolidatedExpenses" }], [{ ...valid, amount: "1.001" }],
      [{ ...valid, extra: true }], [{ ...valid, amount: -1 }],
    ]) expect(parseQuarterlyAdjustments(lines, 2025).ok).toBe(false);
    expect(parseQuarterlyAdjustments([{ ...valid, section: "income", category: "taxTakenOffTradingIncome" }], 2022).ok).toBe(false);
  });
  it("enforces 2022–23 field-specific negative bounds after applying adjustments", () => {
    const options = { startYear: 2022, adjustments: [] };
    expect(mapSelfEmploymentQuarterlyRecords("b", "2022-04-06", "2022-07-05", [row("expense", "adminCosts", "-1")], options).ok).toBe(false);
    expect(mapSelfEmploymentQuarterlyRecords("b", "2022-04-06", "2022-07-05", [row("expense", "professionalFees", "-1")], options).ok).toBe(true);
    const parsed = parseQuarterlyAdjustments([{ section: "disallowable", category: "professionalFees", amount: "-1", explanation: "Correction" }], 2022);
    if (!parsed.ok) throw new Error(parsed.error);
    const base = [row("expense", "professionalFees", "1.00")];
    expect(mapSelfEmploymentQuarterlyRecords("b", "2022-04-06", "2022-07-05", base, { ...options, adjustments: parsed.adjustments }).ok).toBe(false);
    expect(mapSelfEmploymentQuarterlyRecords("b", "2022-04-06", "2022-07-05", base, { startYear: 2023, adjustments: parsed.adjustments }).ok).toBe(true);
  });
  it("does not allow adjustments to substitute for absent transaction categories", () => {
    const parsed = parseQuarterlyAdjustments([{ section: "income", category: "turnover", amount: "100", explanation: "Missing sales" }], 2025);
    if (!parsed.ok) throw new Error(parsed.error);
    const result = mapSelfEmploymentQuarterlyRecords(...dates, [], { startYear: 2025, adjustments: parsed.adjustments });
    expect(result.ok).toBe(false);
  });
});
