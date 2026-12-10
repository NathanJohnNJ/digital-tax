import { describe, expect, it } from "vitest";
import { matchesRetrievedQuarterlyPayload as matches } from "@/lib/compareQuarterlyPayload";

describe("quarterly payload comparison for BSAS", () => {
  const dates = { periodStartDate: "2025-04-06", periodEndDate: "2026-04-05" };
  it("normalizes omitted optional zero amounts and their optional wrappers", () => {
    expect(matches("self-employment", { periodDates: dates, periodIncome: { turnover: 20, other: 0 }, periodExpenses: { adminCosts: 0 } },
      { periodDates: dates, periodIncome: { turnover: 20 }, periodDisallowableExpenses: { adminCostsDisallowable: 0 } })).toBe(true);
    expect(matches("uk-property", { fromDate: dates.periodStartDate, toDate: dates.periodEndDate, ukProperty: { income: { rentARoom: { rentsReceived: 0 } }, expenses: { residentialFinancialCostsCarriedForward: 0 } } },
      { fromDate: dates.periodStartDate, toDate: dates.periodEndDate, ukProperty: {}, submittedOn: "2026-04-06T00:00:00Z" })).toBe(true);
  });
  it.each(["countryCode", "propertyId"])("retains foreign groups while normalizing zero amounts (%s)", (key) => {
    const id = key === "countryCode" ? "FRA" : "8e8b8450-dc1b-4360-8109-7067337b42cb";
    const a = { foreignProperty: [{ [key]: id, income: { rentIncome: { rentAmount: 0 } }, expenses: { broughtFwdResidentialFinancialCost: 0 } }] };
    const b = { foreignProperty: [{ [key]: id }] };
    expect(matches("foreign-property", a, b)).toBe(true);
    expect(matches("foreign-property", a, { foreignProperty: [] })).toBe(false);
  });
  it("rejects changed values, dates, booleans, unknown fields and reporting mode", () => {
    const base = { periodDates: dates, periodIncome: { turnover: 20 } };
    expect(matches("self-employment", base, { ...base, periodIncome: { turnover: 21 } })).toBe(false);
    expect(matches("self-employment", base, { ...base, periodDates: { ...dates, periodEndDate: "2026-03-31" } })).toBe(false);
    expect(matches("self-employment", base, { ...base, periodIncome: { turnover: 20, unknown: 0 } })).toBe(false);
    expect(matches("self-employment", { ...base, periodExpenses: { consolidatedExpenses: 0 } }, base)).toBe(false);
    expect(matches("foreign-property", { foreignProperty: [{ countryCode: "FRA", income: { foreignTaxCreditRelief: false } }] },
      { foreignProperty: [{ countryCode: "FRA" }] })).toBe(false);
    expect(matches("uk-property", { ukProperty: {} }, { ukProperty: {}, extra: 0 })).toBe(false);
  });
});
