import { describe, expect, it } from "vitest";
import { reconciliationDifferences } from "@/lib/annualReconciliation";

describe("annual reconciliation evidence", () => {
  it("returns category and nested field deltas without treating dates as figures", () => {
    expect(reconciliationDifferences(
      { periodDates: { periodStartDate: "2025-04-06", periodEndDate: "2026-04-05" }, periodIncome: { turnover: 100, other: 5 } },
      { periodDates: { periodStartDate: "2025-04-06", periodEndDate: "2026-04-05" }, periodIncome: { turnover: 120, other: 5 } },
    )).toEqual([{ path: "periodIncome.turnover", left: 100, right: 120, delta: 20 }]);
  });

  it("shows omitted fields explicitly instead of assuming they are zero", () => {
    expect(reconciliationDifferences({ periodExpenses: { adminCosts: 10 } }, { periodExpenses: {} })).toEqual([
      { path: "periodExpenses.adminCosts", left: 10, right: null, delta: null },
    ]);
  });
});
