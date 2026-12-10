import { describe, expect, it } from "vitest";
import { buildBsasAdjustments } from "@/lib/bsasAdjustments";

const line = { group: "self", section: "expenses", field: "adminCosts", amount: "-12.34", reason: "tax", explanation: "Private use" };
const propertyId = "8e8b8450-dc1b-4360-8109-7067337b42cb";

describe("BSAS adjustment mapping", () => {
  it("builds signed tax adjustments separately from disallowable additions", () => {
    const result = buildBsasAdjustments("self-employment", 2025, "cash", false, [
      line, { ...line, section: "additions", field: "adminCostsDisallowable", amount: "12.34" },
    ]);
    expect(result.ok && result.payload).toEqual({ expenses: { adminCosts: -12.34 }, additions: { adminCostsDisallowable: 12.34 } });
  });
  it("requires traditional accounting for accrual and prepayment adjustments", () => {
    const accrual = { ...line, reason: "accounting" };
    expect(buildBsasAdjustments("self-employment", 2025, "cash", false, [accrual]).ok).toBe(false);
    expect(buildBsasAdjustments("self-employment", 2025, "traditional", false, [accrual]).ok).toBe(true);
  });
  it("uses the documented zero adjustment shape for each type", () => {
    for (const [type, payload] of [
      ["self-employment", { zeroAdjustments: true }],
      ["uk-property", { ukProperty: { zeroAdjustments: true } }],
      ["foreign-property", { foreignProperty: { zeroAdjustments: true } }],
    ] as const) {
      const result = buildBsasAdjustments(type, 2025, "cash", true, []);
      expect(result.ok && result.payload).toEqual(payload);
      expect(buildBsasAdjustments(type, 2025, "cash", true, [line]).ok).toBe(false);
    }
  });
  it("groups foreign adjustments by country for 2025-26 and property ID afterwards", () => {
    const foreign = { ...line, group: "FRA", field: "repairsAndMaintenance" };
    const first = buildBsasAdjustments("foreign-property", 2025, "cash", false, [foreign]);
    expect(first.ok && first.payload).toEqual({ foreignProperty: { countryLevelDetail: [{ countryCode: "FRA", expenses: { repairsAndMaintenance: -12.34 } }] } });
    const later = buildBsasAdjustments("foreign-property", 2026, "cash", false, [{ ...foreign, group: propertyId }]);
    expect(later.ok && later.payload).toEqual({ foreignProperty: { propertyLevelDetail: [{ propertyId, expenses: { repairsAndMaintenance: -12.34 } }] } });
    expect(buildBsasAdjustments("foreign-property", 2026, "cash", false, [foreign]).ok).toBe(false);
  });
  it("excludes property residential finance-cost BSAS adjustments from 2026-27", () => {
    const cost = { ...line, group: "uk", field: "residentialFinancialCost" };
    expect(buildBsasAdjustments("uk-property", 2025, "cash", false, [cost]).ok).toBe(true);
    expect(buildBsasAdjustments("uk-property", 2026, "cash", false, [cost]).ok).toBe(false);
  });
  it("rejects zero, excessive, incompatible or unexplained adjustments", () => {
    expect(buildBsasAdjustments("self-employment", 2025, "cash", false, [{ ...line, amount: "0" }]).ok).toBe(false);
    expect(buildBsasAdjustments("self-employment", 2025, "cash", false, [{ ...line, amount: "100000000000" }]).ok).toBe(false);
    expect(buildBsasAdjustments("self-employment", 2025, "cash", false, [{ ...line, explanation: "" }]).ok).toBe(false);
    expect(buildBsasAdjustments("self-employment", 2025, "cash", false, [line, { ...line, field: "consolidatedExpenses" }]).ok).toBe(false);
    expect(buildBsasAdjustments("self-employment", 2025, "cash", false, [line, { ...line, amount: "12.34" }]).ok).toBe(false);
  });
});
