import { isUuid, RECORD_CATEGORIES, type RecordBusinessType } from "@/lib/digitalRecords";

export type AccountingBasis = "cash" | "traditional";
export type AdjustmentLine = {
  group: string;
  section: "income" | "expenses" | "additions";
  field: string;
  amount: string;
  reason: "tax" | "accounting" | "other";
  explanation: string;
};
const MAX = BigInt("9999999999999");
const propertyIncome = ["totalRentsReceived", "premiumsOfLeaseGrant", "otherPropertyIncome"];

export function bsasFields(type: RecordBusinessType, year: number, section: AdjustmentLine["section"]): string[] {
  const expenses = [...RECORD_CATEGORIES[type].expense, "consolidatedExpenses"];
  if (year >= 2026 && type !== "self-employment") expenses.splice(expenses.indexOf("residentialFinancialCost"), 1);
  return section === "income" ? type === "self-employment" ? [...RECORD_CATEGORIES[type].income]
    : type === "uk-property" ? [...propertyIncome, "reversePremiums"] : [...propertyIncome]
    : section === "expenses" ? expenses
      : type === "self-employment" ? RECORD_CATEGORIES[type].expense.map((field) => `${field}Disallowable`) : [];
}

function amount(value: unknown): bigint | undefined {
  if (typeof value !== "string" || !/^-?\d{1,11}(?:\.\d{1,2})?$/.test(value)) return undefined;
  const negative = value.startsWith("-");
  const [whole, fraction = ""] = (negative ? value.slice(1) : value).split(".");
  const pence = BigInt(whole) * BigInt(100) + BigInt(fraction.padEnd(2, "0"));
  return negative ? -pence : pence;
}

export function buildBsasAdjustments(type: RecordBusinessType, year: number, basis: unknown, zero: unknown, input: unknown):
  { ok: true; payload: Record<string, unknown>; lines: AdjustmentLine[]; basis: AccountingBasis }
  | { ok: false; error: string } {
  if ((basis !== "cash" && basis !== "traditional") || typeof zero !== "boolean" || !Array.isArray(input) || input.length > 200) {
    return { ok: false, error: "Select an accounting basis and valid adjustments." };
  }
  if (zero && input.length !== 0 || !zero && input.length === 0) {
    return { ok: false, error: "Choose zero adjustments or provide at least one adjustment, not both." };
  }
  if (zero) return { ok: true, basis, lines: [], payload: type === "self-employment"
    ? { zeroAdjustments: true } : { [type === "uk-property" ? "ukProperty" : "foreignProperty"]: { zeroAdjustments: true } } };

  const groups = new Map<string, Map<string, bigint>>();
  const lines: AdjustmentLine[] = [];
  for (const raw of input) {
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) return { ok: false, error: "Adjustment entry is invalid." };
    const item = raw as Record<string, unknown>;
    if (Object.keys(item).some((key) => !["group", "section", "field", "amount", "reason", "explanation"].includes(key))
      || typeof item.group !== "string" || typeof item.field !== "string"
      || (item.section !== "income" && item.section !== "expenses" && item.section !== "additions")
      || (item.reason !== "tax" && item.reason !== "accounting" && item.reason !== "other")
      || (item.reason === "accounting" && basis !== "traditional")
      || typeof item.explanation !== "string" || !item.explanation.trim() || item.explanation.length > 500) {
      return { ok: false, error: "Each adjustment requires an eligible type, accounting basis and explanation." };
    }
    const groupValid = type !== "foreign-property" ? item.group === (type === "uk-property" ? "uk" : "self")
      : year === 2025 ? /^[A-Z]{3}$/.test(item.group) : isUuid(item.group) && item.group === item.group.toLowerCase();
    const fields = bsasFields(type, year, item.section);
    const pence = amount(item.amount);
    if (!groupValid || !fields.includes(item.field) || pence === undefined || pence === BigInt(0) || pence > MAX || pence < -MAX) {
      return { ok: false, error: "An adjustment has an unsupported field, property or non-zero amount." };
    }
    const totals = groups.get(item.group) ?? new Map<string, bigint>();
    const key = `${item.section}:${item.field}`;
    totals.set(key, (totals.get(key) ?? BigInt(0)) + pence);
    groups.set(item.group, totals);
    lines.push({ group: item.group, section: item.section, field: item.field, amount: item.amount as string, reason: item.reason, explanation: item.explanation.trim() });
  }
  const entries: Record<string, unknown>[] = [];
  for (const [group, totals] of [...groups.entries()].sort(([a], [b]) => a.localeCompare(b))) {
    const sections: Record<string, Record<string, number>> = {};
    for (const [key, pence] of [...totals.entries()].sort(([a], [b]) => a.localeCompare(b))) {
      if (pence === BigInt(0) || pence > MAX || pence < -MAX) return { ok: false, error: "A combined adjustment is zero or outside HMRC's limit." };
      const [section, field] = key.split(":");
      (sections[section] ??= {})[field] = Number(pence) / 100;
    }
    if (sections.expenses?.consolidatedExpenses !== undefined && Object.keys(sections.expenses).length > 1) {
      return { ok: false, error: "Do not combine consolidated and itemised expense adjustments." };
    }
    entries.push({ ...(type === "foreign-property" ? { [year === 2025 ? "countryCode" : "propertyId"]: group } : {}), ...sections });
  }
  const payload = type === "self-employment" ? entries[0] : type === "uk-property"
    ? { ukProperty: entries[0] } : { foreignProperty: { [year === 2025 ? "countryLevelDetail" : "propertyLevelDetail"]: entries } };
  return { ok: true, payload, lines, basis };
}
