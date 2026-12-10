import { describe, expect, it } from "vitest";
import { mapPropertyQuarterlyRecords, parsePropertyExtras, type PropertyTotalRow } from "@/lib/propertyQuarterlyRecords";

const id = "8e8b8450-dc1b-4360-8109-7067337b42cb";
const row = (recordType: string, category: string, amountGbp: string, country = "FRA", propertyId: string | null = id): PropertyTotalRow =>
  ({ recordType, category, amountGbp, recordCount: "1", recordVersions: `${category}:1`, foreignPropertyCountryCode: country, foreignPropertyId: propertyId });

describe("property quarterly record mapping", () => {
  it("maps UK categories and supplementary brought-forward costs separately from current restricted costs", () => {
    const extras = parsePropertyExtras([{ group: "uk", note: "Prior-year balance", broughtForward: "12.34", taxDeducted: "5.00" }], "uk-property", 2025);
    expect(extras.ok).toBe(true);
    if (!extras.ok) return;
    const result = mapPropertyQuarterlyRecords("b", "uk-property", 2025, "2025-04-06", "2025-07-05", [
      row("income", "periodAmount", "100.25"), row("expense", "financialCosts", "-0.10"),
      row("expense", "residentialFinancialCost", "20.00"),
    ], extras.extras);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.payload).toEqual({ fromDate: "2025-04-06", toDate: "2025-07-05", ukProperty: {
      income: { periodAmount: 100.25, taxDeducted: 5 },
      expenses: { financialCosts: -0.1, residentialFinancialCost: 20, residentialFinancialCostsCarriedForward: 12.34 },
    } });
  });

  it("groups 2025-26 foreign records by country and later records by property ID", () => {
    const rows = [row("income", "rentIncome", "10.10"), row("income", "rentIncome", "0.20", "FRA", "99999999-9999-4999-8999-999999999999"), row("expense", "residentialFinancialCost", "2.00")];
    const first = mapPropertyQuarterlyRecords("b", "foreign-property", 2025, "2025-04-06", "2025-07-05", rows, []);
    expect(first.ok && first.payload.foreignProperty).toEqual([{ countryCode: "FRA", income: { rentIncome: { rentAmount: 10.3 } }, expenses: { residentialFinancialCost: 2 } }]);
    const later = mapPropertyQuarterlyRecords("b", "foreign-property", 2026, "2026-04-06", "2026-07-05", rows, []);
    expect(later.ok && later.payload.foreignProperty).toEqual([
      { propertyId: id, income: { rentIncome: { rentAmount: 10.1 } }, expenses: { residentialFinancialCost: 2 } },
      { propertyId: "99999999-9999-4999-8999-999999999999", income: { rentIncome: { rentAmount: 0.2 } } },
    ]);
  });

  it("does not invent foreign tax values, and binds reviewed evidence and record versions", () => {
    const input = [row("income", "rentIncome", "10.00")];
    const first = mapPropertyQuarterlyRecords("b", "foreign-property", 2026, "2026-04-06", "2026-07-05", input, []);
    const second = mapPropertyQuarterlyRecords("b", "foreign-property", 2026, "2026-04-06", "2026-07-05", [{ ...input[0], recordVersions: "id:2" }], []);
    const extra = parsePropertyExtras([{ group: id, note: "Evidence", foreignTaxCreditRelief: false, foreignTaxPaidOrDeducted: "2.50" }], "foreign-property", 2026);
    expect(extra.ok).toBe(true);
    if (!extra.ok || !first.ok || !second.ok) return;
    const third = mapPropertyQuarterlyRecords("b", "foreign-property", 2026, "2026-04-06", "2026-07-05", input, extra.extras);
    expect(first.fingerprint).not.toBe(second.fingerprint);
    expect(third.ok && third.fingerprint).not.toBe(first.fingerprint);
    expect(third.ok && third.payload.foreignProperty).toEqual([{ propertyId: id, income: { rentIncome: { rentAmount: 10 }, foreignTaxPaidOrDeducted: 2.5, foreignTaxCreditRelief: false } }]);
  });

  it("rejects missing identifiers, negative income/restricted costs and malformed supplementary entries", () => {
    expect(mapPropertyQuarterlyRecords("b", "foreign-property", 2026, "2026-04-06", "2026-07-05", [row("income", "rentIncome", "1.00", "FRA", null)], []).ok).toBe(false);
    expect(mapPropertyQuarterlyRecords("b", "foreign-property", 2025, "2025-04-06", "2025-07-05", [row("income", "rentIncome", "-0.01")], []).ok).toBe(false);
    expect(mapPropertyQuarterlyRecords("b", "uk-property", 2025, "2025-04-06", "2025-07-05", [row("expense", "residentialFinancialCost", "-0.01")], []).ok).toBe(false);
    expect(parsePropertyExtras([{ group: "uk", note: "", broughtForward: "2.00" }], "uk-property", 2025).ok).toBe(false);
    expect(parsePropertyExtras([{ group: id, note: "x", foreignTaxPaidOrDeducted: "-1" }], "foreign-property", 2026).ok).toBe(false);
    expect(parsePropertyExtras([{ group: id, note: "x", residentialFinancialCost: "20" }], "foreign-property", 2026).ok).toBe(false);
  });
});
