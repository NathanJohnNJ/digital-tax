import { describe, expect, it } from "vitest";
import { RECORD_CATEGORIES, type RecordBusinessType } from "@/lib/digitalRecords";
import { mapSelfEmploymentQuarterlyRecords, parseQuarterlyAdjustments } from "@/lib/selfEmploymentQuarterlyRecords";
import { mapPropertyQuarterlyRecords, parsePropertyExtras, type PropertyTotalRow } from "@/lib/propertyQuarterlyRecords";
import { bsasFields, buildBsasAdjustments, type AdjustmentLine } from "@/lib/bsasAdjustments";

// Independently enumerated from HMRC's cumulative and BSAS schemas.
const selfIncome = ["turnover", "other"];
const selfExpenses = ["costOfGoods", "paymentsToSubcontractors", "wagesAndStaffCosts", "carVanTravelExpenses",
  "premisesRunningCosts", "maintenanceCosts", "adminCosts", "businessEntertainmentCosts", "advertisingCosts",
  "interestOnBankOtherLoans", "financeCharges", "irrecoverableDebts", "professionalFees", "depreciation", "otherExpenses"];
const ukIncome = ["periodAmount", "otherIncome", "premiumsOfLeaseGrant", "reversePremiums"];
const foreignIncome = ["rentIncome", "premiumsOfLeaseGrant", "otherPropertyIncome"];
const propertyExpenses = ["premisesRunningCosts", "repairsAndMaintenance", "financialCosts", "professionalFees",
  "costOfServices", "travelCosts", "other", "residentialFinancialCost"];
const id1 = "8e8b8450-dc1b-4360-8109-7067337b42cb";
const id2 = "99999999-9999-4999-8999-999999999999";
const from = "2025-04-06", to = "2026-04-05";
const propertyRow = (recordType: string, category: string, amountGbp: string, propertyId = id1, country = "FRA"): PropertyTotalRow =>
  ({ recordType, category, amountGbp, recordCount: "1", recordVersions: `${propertyId}:1`,
    foreignPropertyId: propertyId, foreignPropertyCountryCode: country });
const line = (group: string, section: AdjustmentLine["section"], field: string, amount = "-0.10", reason: AdjustmentLine["reason"] = "tax"): AdjustmentLine =>
  ({ group, section, field, amount, reason, explanation: "Reviewed category" });

describe("quarterly category contract matrix", () => {
  it("keeps the independently listed schema categories aligned with record categories", () => {
    expect(RECORD_CATEGORIES["self-employment"].income).toEqual(selfIncome);
    expect(RECORD_CATEGORIES["self-employment"].expense).toEqual(selfExpenses);
    expect(RECORD_CATEGORIES["uk-property"].income).toEqual(ukIncome);
    expect(RECORD_CATEGORIES["foreign-property"].income).toEqual(foreignIncome);
    for (const type of ["uk-property", "foreign-property"] as const) {
      expect([...RECORD_CATEGORIES[type].expense].sort()).toEqual([...propertyExpenses].sort());
    }
  });

  it.each([...selfIncome.map((field) => ["income", field] as const),
    ...selfExpenses.map((field) => ["expense", field] as const)])("maps self-employment %s %s without moving value to another category", (kind, field) => {
    const result = mapSelfEmploymentQuarterlyRecords("b", from, to, [
      { recordType: kind, category: field, amountGbp: "0.30", recordCount: "2", recordVersions: "a:1,b:1" },
    ], { startYear: 2025, adjustments: [] });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    const section = result.payload[kind === "income" ? "periodIncome" : "periodExpenses"] as Record<string, number>;
    expect(section[field]).toBe(0.3);
    expect(Object.entries(section).filter(([key, value]) => key !== field && value !== 0)).toEqual([]);
    expect(result.payload).not.toHaveProperty("periodDisallowableExpenses");
  });

  it.each(selfExpenses)("keeps %s gross expense and its disallowable adjustment separate in pence", (field) => {
    const parsed = parseQuarterlyAdjustments([{ section: "disallowable", category: field, amount: "0.10", explanation: "Private share" }], 2025);
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;
    const result = mapSelfEmploymentQuarterlyRecords("b", from, to,
      [{ recordType: "expense", category: field, amountGbp: "0.30", recordCount: "2", recordVersions: "a:1,b:1" }],
      { startYear: 2025, adjustments: parsed.adjustments });
    expect(result.ok && result.payload.periodExpenses).toMatchObject({ [field]: 0.3 });
    expect(result.ok && result.payload.periodDisallowableExpenses).toEqual({ [`${field}Disallowable`]: 0.1 });
  });

  it.each([...ukIncome.map((field) => ["income", field] as const),
    ...propertyExpenses.map((field) => ["expense", field] as const)])("maps UK %s %s to its own quarterly field", (kind, field) => {
    const result = mapPropertyQuarterlyRecords("b", "uk-property", 2025, from, to, [propertyRow(kind, field, "0.30")], []);
    expect(result.ok && result.payload.ukProperty).toEqual({ [kind === "income" ? "income" : "expenses"]: { [field]: 0.3 } });
  });

  it.each([2025, 2026])("maps every foreign category by country/property with exact group sums in %i", (year) => {
    const rows = [...foreignIncome.map((field) => propertyRow("income", field, "0.10")),
      ...propertyExpenses.map((field) => propertyRow("expense", field, "0.10")),
      ...foreignIncome.map((field) => propertyRow("income", field, "0.20", id2)),
      ...propertyExpenses.map((field) => propertyRow("expense", field, "0.20", id2))];
    const result = mapPropertyQuarterlyRecords("b", "foreign-property", year, `${year}-04-06`, `${year + 1}-04-05`, rows, []);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    const make = (value: number) => ({
      income: { rentIncome: { rentAmount: value }, premiumsOfLeaseGrant: value, otherPropertyIncome: value },
      expenses: Object.fromEntries(propertyExpenses.map((field) => [field, value])),
    });
    expect(result.payload.foreignProperty).toEqual(year === 2025
      ? [{ countryCode: "FRA", ...make(0.3) }]
      : [{ propertyId: id1, ...make(0.1) }, { propertyId: id2, ...make(0.2) }]);
  });

  it.each(["uk-property", "foreign-property"] as const)("separates current restricted and brought-forward %s finance costs and enforces nonnegative bounds", (type) => {
    const group = type === "uk-property" ? "uk" : "FRA";
    const extra = parsePropertyExtras([{ group, note: "Prior year", broughtForward: "99999999999.99" }], type, 2025);
    expect(extra.ok).toBe(true);
    if (!extra.ok) return;
    const result = mapPropertyQuarterlyRecords("b", type, 2025, from, to, [propertyRow("expense", "residentialFinancialCost", "99999999999.99")], extra.extras);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    const entry = type === "uk-property" ? result.payload.ukProperty : (result.payload.foreignProperty as unknown[])[0];
    expect(entry).toMatchObject({ expenses: { residentialFinancialCost: 99999999999.99,
      [type === "uk-property" ? "residentialFinancialCostsCarriedForward" : "broughtFwdResidentialFinancialCost"]: 99999999999.99 } });
    for (const value of ["-0.01", "100000000000.00", "0.001"]) {
      expect(mapPropertyQuarterlyRecords("b", type, 2025, from, to, [propertyRow("expense", "residentialFinancialCost", value)], []).ok).toBe(false);
      expect(parsePropertyExtras([{ group, note: "Prior year", broughtForward: value }], type, 2025).ok).toBe(false);
    }
  });
});

describe("BSAS category and accounting-basis matrix", () => {
  const cases: { type: RecordBusinessType; group: string; year: number; income: string[]; expenses: string[] }[] = [
    { type: "self-employment", group: "self", year: 2025, income: selfIncome, expenses: selfExpenses },
    { type: "uk-property", group: "uk", year: 2025, income: ["totalRentsReceived", "premiumsOfLeaseGrant", "reversePremiums", "otherPropertyIncome"], expenses: propertyExpenses },
    { type: "foreign-property", group: "FRA", year: 2025, income: ["totalRentsReceived", "premiumsOfLeaseGrant", "otherPropertyIncome"], expenses: propertyExpenses },
    { type: "uk-property", group: "uk", year: 2026, income: ["totalRentsReceived", "premiumsOfLeaseGrant", "reversePremiums", "otherPropertyIncome"], expenses: propertyExpenses.filter((field) => field !== "residentialFinancialCost") },
    { type: "foreign-property", group: id1, year: 2026, income: ["totalRentsReceived", "premiumsOfLeaseGrant", "otherPropertyIncome"], expenses: propertyExpenses.filter((field) => field !== "residentialFinancialCost") },
  ];
  it.each(cases)("maps every $type category for $year as signed non-zero deltas under both bases", ({ type, year, group, income, expenses }) => {
    expect([...bsasFields(type, year, "income")].sort()).toEqual([...income].sort());
    expect([...bsasFields(type, year, "expenses")].sort()).toEqual([...expenses, "consolidatedExpenses"].sort());
    for (const basis of ["cash", "traditional"] as const) {
      for (const [section, fields] of [["income", income], ["expenses", expenses], ["expenses", ["consolidatedExpenses"]]] as const) {
        for (const field of fields) {
          const result = buildBsasAdjustments(type, year, basis, false, [line(group, section, field, "-0.10"), line(group, section, field, "0.03")]);
          const entry = { [section]: { [field]: -0.07 } };
          const expected = type === "self-employment" ? entry : type === "uk-property" ? { ukProperty: entry }
            : { foreignProperty: { [year === 2025 ? "countryLevelDetail" : "propertyLevelDetail"]: [{ [year === 2025 ? "countryCode" : "propertyId"]: group, ...entry }] } };
          expect(result.ok && result.payload).toEqual(expected);
        }
      }
      expect(buildBsasAdjustments(type, year, basis, false, [line(group, "expenses", expenses[0], "1", "accounting")]).ok)
        .toBe(basis === "traditional");
      expect(buildBsasAdjustments(type, year, basis, false, [line(group, "expenses", expenses[0], "1", "tax")]).ok).toBe(true);
    }
  });
  it.each(selfExpenses)("maps a signed %s disallowable addition independently", (field) => {
    const result = buildBsasAdjustments("self-employment", 2025, "cash", false, [line("self", "additions", `${field}Disallowable`, "0.10")]);
    expect(result.ok && result.payload).toEqual({ additions: { [`${field}Disallowable`]: 0.1 } });
  });
  it.each(["uk-property", "foreign-property"] as const)("permits non-zero signed %s restricted finance-cost adjustments in 2025, not 2026", (type) => {
    const group = type === "uk-property" ? "uk" : "FRA";
    for (const value of ["-99999999999.99", "99999999999.99", "-0.01", "0.01"]) {
      expect(buildBsasAdjustments(type, 2025, "cash", false, [line(group, "expenses", "residentialFinancialCost", value)]).ok).toBe(true);
    }
    for (const value of ["0", "100000000000.00", "-100000000000.00", "0.001"]) {
      expect(buildBsasAdjustments(type, 2025, "cash", false, [line(group, "expenses", "residentialFinancialCost", value)]).ok).toBe(false);
    }
    expect(buildBsasAdjustments(type, 2026, "cash", false, [line(type === "uk-property" ? "uk" : id1, "expenses", "residentialFinancialCost")]).ok).toBe(false);
  });
});
