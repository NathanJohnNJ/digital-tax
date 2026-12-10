import type { RecordBusinessType } from "@/lib/digitalRecords";

type ObjectValue = Record<string, unknown>;
const object = (value: unknown): value is ObjectValue =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const selfExpenses = ["costOfGoods", "paymentsToSubcontractors", "wagesAndStaffCosts", "carVanTravelExpenses",
  "premisesRunningCosts", "maintenanceCosts", "adminCosts", "interestOnBankOtherLoans", "financeCharges",
  "irrecoverableDebts", "professionalFees", "depreciation", "otherExpenses", "advertisingCosts", "businessEntertainmentCosts"];
const propertyExpenses = ["premisesRunningCosts", "repairsAndMaintenance", "financialCosts", "professionalFees",
  "costOfServices", "other", "travelCosts"];

function amount(value: unknown): number | undefined {
  if (typeof value !== "number" || !Number.isFinite(value) || Math.abs(value) > 99999999999.99) return undefined;
  const cents = Math.round(value * 100);
  return Math.abs(value * 100 - cents) < 0.0001 && Number.isSafeInteger(cents) ? cents : undefined;
}

// Sum only explicitly reported values. Unknown fields or incompatible reporting
// modes make this comparison unavailable rather than silently dropping data.
function subtotal(sections: unknown[], fields: string[], excluded: string[], nested?: Record<string, string>): number | undefined {
  let total = 0;
  let count = 0;
  for (const section of sections) {
    if (section === undefined) continue;
    if (!object(section)) return undefined;
    if ("consolidatedExpenses" in section && fields.some((field) => field !== "consolidatedExpenses" && field in section)) return undefined;
    for (const [key, value] of Object.entries(section)) {
      if (excluded.includes(key)) continue;
      if (nested && key in nested) {
        if (!object(value) || Object.keys(value).some((item) => item !== nested[key])) return undefined;
        if (!(nested[key] in value)) continue;
        const cents = amount(value[nested[key]]);
        if (cents === undefined) return undefined;
        total += cents; count++;
      } else {
        if (!fields.includes(key)) return undefined;
        const cents = amount(value);
        if (cents === undefined) return undefined;
        total += cents; count++;
      }
      if (!Number.isSafeInteger(total)) return undefined;
    }
  }
  return count ? total : undefined;
}

export type BsasTotalComparison = { quarterly: number; hmrc: number; difference: number };

// Informational only: the API documents calculated totals, not a general
// equality rule against a quarterly input subtotal.
export function compareBsasTotals(
  type: RecordBusinessType, year: number, snapshot: { fromDate: string; toDate: string; payload: unknown }, summary: unknown,
): { income?: BsasTotalComparison; expenses?: BsasTotalComparison } {
  if (!Number.isInteger(year) || year < 2025 || !object(summary) || !object(summary.inputs) || !object(summary.inputs.submissionPeriod)
    || summary.inputs.submissionPeriod.startDate !== snapshot.fromDate || summary.inputs.submissionPeriod.endDate !== snapshot.toDate
    || !object(snapshot.payload) || !object(summary.adjustableSummaryCalculation)) return {};
  const payload = snapshot.payload;
  let income: number | undefined;
  let expenses: number | undefined;
  if (type === "self-employment") {
    if (Object.keys(payload).some((key) => !["periodDates", "periodIncome", "periodExpenses", "periodDisallowableExpenses"].includes(key))) return {};
    if (!object(payload.periodDates) || payload.periodDates.periodStartDate !== snapshot.fromDate || payload.periodDates.periodEndDate !== snapshot.toDate) return {};
    income = subtotal([payload.periodIncome], ["turnover", "other"], ["taxTakenOffTradingIncome"]);
    expenses = subtotal([payload.periodExpenses], [...selfExpenses, "consolidatedExpenses"], []);
  } else {
    if (Object.keys(payload).some((key) => !["fromDate", "toDate", type === "uk-property" ? "ukProperty" : "foreignProperty"].includes(key))) return {};
    if (payload.fromDate !== snapshot.fromDate || payload.toDate !== snapshot.toDate) return {};
    const groups = type === "uk-property" ? [payload.ukProperty] : payload.foreignProperty;
    if (!Array.isArray(groups) || !groups.length || groups.some((group) => !object(group))) return {};
    const groupKeys = type === "uk-property" ? ["income", "expenses"]
      : [year === 2025 ? "countryCode" : "propertyId", "income", "expenses"];
    if (groups.some((group) => Object.keys(group as ObjectValue).some((key) => !groupKeys.includes(key)))) return {};
    if (type === "foreign-property") {
      const key = year === 2025 ? "countryCode" : "propertyId";
      const ids = groups.map((group) => (group as ObjectValue)[key]);
      if (ids.some((id) => typeof id !== "string" || !id) || new Set(ids.map((id) => (id as string).toLowerCase())).size !== ids.length) return {};
    }
    const items = groups as ObjectValue[];
    income = type === "uk-property"
      ? subtotal(items.map((group) => group.income), ["premiumsOfLeaseGrant", "reversePremiums", "periodAmount", "otherIncome"], ["taxDeducted"], { rentARoom: "rentsReceived" })
      : subtotal(items.map((group) => group.income), ["premiumsOfLeaseGrant", "otherPropertyIncome"],
        ["foreignTaxCreditRelief", "foreignTaxPaidOrDeducted", "specialWithholdingTaxOrUkTaxPaid"], { rentIncome: "rentAmount" });
    expenses = subtotal(items.map((group) => group.expenses), [...propertyExpenses, "consolidatedExpenses"],
      ["residentialFinancialCost", "residentialFinancialCostsCarriedForward", "broughtFwdResidentialFinancialCost", "rentARoom"]);
  }
  function result(quarterly: number | undefined, value: unknown): BsasTotalComparison | undefined {
    const hmrc = amount(value);
    if (quarterly === undefined || hmrc === undefined || !Number.isSafeInteger(hmrc - quarterly)) return undefined;
    return { quarterly, hmrc, difference: hmrc - quarterly };
  }
  return { income: result(income, summary.adjustableSummaryCalculation.totalIncome),
    expenses: result(expenses, summary.adjustableSummaryCalculation.totalExpenses) };
}
