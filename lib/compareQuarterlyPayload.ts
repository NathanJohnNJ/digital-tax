import { isRecord } from "@/app/api/utils/hmrcValidation";
import type { RecordBusinessType } from "@/lib/digitalRecords";

// These are optional numeric fields in the 2025-26+ cumulative schemas.
// Consolidated expenses are deliberately excluded: their presence selects
// a reporting mode and is not interchangeable with itemised expenses.
const selfIncome = ["turnover", "other", "taxTakenOffTradingIncome"];
const selfExpenses = ["costOfGoods", "paymentsToSubcontractors", "wagesAndStaffCosts", "carVanTravelExpenses",
  "premisesRunningCosts", "maintenanceCosts", "adminCosts", "businessEntertainmentCosts", "advertisingCosts",
  "interestOnBankOtherLoans", "financeCharges", "irrecoverableDebts", "professionalFees", "depreciation", "otherExpenses"];
const propertyExpenses = ["premisesRunningCosts", "repairsAndMaintenance", "financialCosts", "professionalFees",
  "travelCosts", "costOfServices", "other", "residentialFinancialCost"];
const optionalAmounts: Record<string, readonly string[]> = {
  periodIncome: selfIncome,
  periodExpenses: selfExpenses,
  periodDisallowableExpenses: selfExpenses.map((field) => `${field}Disallowable`),
  "ukProperty.income": ["premiumsOfLeaseGrant", "reversePremiums", "periodAmount", "taxDeducted", "otherIncome"],
  "ukProperty.income.rentARoom": ["rentsReceived"],
  "ukProperty.expenses": [...propertyExpenses, "residentialFinancialCostsCarriedForward"],
  "ukProperty.expenses.rentARoom": ["amountClaimed"],
  "foreignProperty.*.income": ["premiumsOfLeaseGrant", "otherPropertyIncome", "foreignTaxPaidOrDeducted", "specialWithholdingTaxOrUkTaxPaid"],
  "foreignProperty.*.income.rentIncome": ["rentAmount"],
  "foreignProperty.*.expenses": [...propertyExpenses, "broughtFwdResidentialFinancialCost"],
};
const optionalObjects = new Set([
  "periodIncome", "periodExpenses", "periodDisallowableExpenses",
  "ukProperty.income", "ukProperty.expenses", "ukProperty.income.rentARoom", "ukProperty.expenses.rentARoom",
  "foreignProperty.*.income", "foreignProperty.*.expenses", "foreignProperty.*.income.rentIncome",
]);

function canonical(value: unknown, path = ""): unknown {
  if (Array.isArray(value)) {
    return value.map((item) => canonical(item, `${path}.*`))
      .sort((a, b) => JSON.stringify(a).localeCompare(JSON.stringify(b)));
  }
  if (!isRecord(value)) return value;
  const entries = Object.entries(value).flatMap(([key, item]) => {
    if (item === 0 && optionalAmounts[path]?.includes(key)) return [];
    const childPath = path ? `${path}.${key}` : key;
    const child = canonical(item, childPath);
    if (optionalObjects.has(childPath) && isRecord(child) && Object.keys(child).length === 0) return [];
    return [[key, child] as const];
  }).sort(([a], [b]) => a.localeCompare(b));
  return Object.fromEntries(entries);
}

export function matchesRetrievedQuarterlyPayload(type: RecordBusinessType, payload: unknown, response: unknown): boolean {
  if (!isRecord(payload) || !isRecord(response)) return false;
  const allowed = type === "self-employment"
    ? ["periodDates", "periodIncome", "periodExpenses", "periodDisallowableExpenses"]
    : ["fromDate", "toDate", type === "uk-property" ? "ukProperty" : "foreignProperty"];
  if (Object.keys(response).some((key) => !allowed.includes(key) && !(type !== "self-employment" && key === "submittedOn"))) return false;
  const relevant = Object.fromEntries(Object.entries(response).filter(([key]) => allowed.includes(key)));
  return JSON.stringify(canonical(payload)) === JSON.stringify(canonical(relevant));
}
