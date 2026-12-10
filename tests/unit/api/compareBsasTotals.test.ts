import { describe, expect, it } from "vitest";
import { compareBsasTotals } from "@/lib/compareBsasTotals";

const start = "2025-04-06", end = "2026-04-05";
const summary = { inputs: { submissionPeriod: { startDate: start, endDate: end } },
  adjustableSummaryCalculation: { totalIncome: 110, totalExpenses: 40, deductions: { tradingAllowance: 1000 } } };
const self = { fromDate: start, toDate: end, payload: { periodDates: { periodStartDate: start, periodEndDate: end },
  periodIncome: { turnover: 100, other: 0.01, taxTakenOffTradingIncome: 20 },
  periodExpenses: { costOfGoods: 30, adminCosts: 5 }, periodDisallowableExpenses: { adminCostsDisallowable: 2 } } };
const property = (entries: unknown) => ({ fromDate: start, toDate: end, payload: { fromDate: start, toDate: end, foreignProperty: entries } });

describe("informational BSAS total comparison", () => {
  it("compares reported self-employment subtotals in pence, without incorporating annual or disallowable values", () => {
    expect(compareBsasTotals("self-employment", 2025, self, summary)).toEqual({
      income: { quarterly: 10001, hmrc: 11000, difference: 999 },
      expenses: { quarterly: 3500, hmrc: 4000, difference: 500 },
    });
  });
  it("excludes property finance costs and relief while including reported rents and other property income", () => {
    const snapshot = { fromDate: start, toDate: end, payload: { fromDate: start, toDate: end,
      ukProperty: { income: { periodAmount: 100, rentARoom: { rentsReceived: 10 }, taxDeducted: 20 },
        expenses: { repairsAndMaintenance: 30, residentialFinancialCost: 25, residentialFinancialCostsCarriedForward: 4, rentARoom: { amountClaimed: 6 } } } } };
    expect(compareBsasTotals("uk-property", 2025, snapshot, summary)).toEqual({
      income: { quarterly: 11000, hmrc: 11000, difference: 0 },
      expenses: { quarterly: 3000, hmrc: 4000, difference: 1000 },
    });
  });
  it.each([[2025, "countryCode"], [2026, "propertyId"]] as const)("sums foreign inputs across %s groups without mapping them to country calculations", (year, key) => {
    const startDate = `${year}-04-06`, endDate = `${year + 1}-04-05`;
    const entries = [{ [key]: "first", income: { rentIncome: { rentAmount: 100 }, foreignTaxCreditRelief: true }, expenses: { consolidatedExpenses: 20, residentialFinancialCost: 99 } },
      { [key]: "second", income: { otherPropertyIncome: 10 }, expenses: { other: 10 } }];
    const snapshot = { fromDate: startDate, toDate: endDate, payload: { fromDate: startDate, toDate: endDate, foreignProperty: entries } };
    const yearSummary = { ...summary, inputs: { submissionPeriod: { startDate, endDate } } };
    expect(compareBsasTotals("foreign-property", year, snapshot, yearSummary)).toEqual({
      income: { quarterly: 11000, hmrc: 11000, difference: 0 },
      expenses: { quarterly: 3000, hmrc: 4000, difference: 1000 },
    });
  });
  it("does not infer omitted figures or an omitted HMRC total as zero", () => {
    expect(compareBsasTotals("self-employment", 2025, { ...self, payload: { ...self.payload, periodIncome: {} } },
      { ...summary, adjustableSummaryCalculation: { totalIncome: 0 } })).toEqual({ income: undefined, expenses: undefined });
  });
  it("allows explicit zero and negative expenses without asserting equality", () => {
    expect(compareBsasTotals("self-employment", 2026, { ...self, payload: { ...self.payload, periodExpenses: { adminCosts: -2, otherExpenses: 0 } } }, summary).expenses)
      .toEqual({ quarterly: -200, hmrc: 4000, difference: 4200 });
  });
  it("does not compare unknown fields, malformed amounts or mixed expense reporting modes", () => {
    for (const expenses of [{ futureField: 1 }, { adminCosts: "3" }, { adminCosts: 1.001 },
      { adminCosts: 0, consolidatedExpenses: 0 }]) {
      expect(compareBsasTotals("self-employment", 2025, { ...self, payload: { ...self.payload, periodExpenses: expenses } }, summary).expenses).toBeUndefined();
    }
  });
  it("requires matching summary and payload periods and a supported year", () => {
    expect(compareBsasTotals("self-employment", 2024, self, summary)).toEqual({});
    expect(compareBsasTotals("self-employment", 2025, self, { ...summary, inputs: {} })).toEqual({});
    expect(compareBsasTotals("self-employment", 2025, { ...self, toDate: "2026-03-31" }, summary)).toEqual({});
  });
  it("rejects foreign groups without the year-specific identifier or with duplicates", () => {
    expect(compareBsasTotals("foreign-property", 2026, property([{ countryCode: "FRA", income: { rentIncome: { rentAmount: 100 } } }]), summary)).toEqual({});
    expect(compareBsasTotals("foreign-property", 2025, property([{ countryCode: "FRA" }, { countryCode: "FRA" }]), summary)).toEqual({});
    expect(compareBsasTotals("foreign-property", 2025, property([{ countryCode: "FRA", futureGroup: 100 }]), summary)).toEqual({});
  });
});
