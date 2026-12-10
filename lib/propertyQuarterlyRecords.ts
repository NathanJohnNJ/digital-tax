import { createHash } from "node:crypto";
import { isUuid, RECORD_CATEGORIES } from "@/lib/digitalRecords";

export type PropertyBusinessType = "uk-property" | "foreign-property";
export type PropertyTotalRow = {
  recordType: string | null;
  category: string | null;
  recordCount: string;
  amountGbp: string;
  recordVersions: string | null;
  foreignPropertyId: string | null;
  foreignPropertyCountryCode: string | null;
};
export type PropertyExtra = {
  group: string;
  note: string;
  taxDeducted?: string;
  rentsReceived?: string;
  amountClaimed?: string;
  broughtForward?: string;
  foreignTaxPaidOrDeducted?: string;
  specialWithholdingTaxOrUkTaxPaid?: string;
  foreignTaxCreditRelief?: boolean;
};

const maxPennies = BigInt("9999999999999");
function pennies(value: unknown): bigint | undefined {
  if (typeof value !== "string" || !/^-?\d{1,11}(?:\.\d{1,2})?$/.test(value)) return undefined;
  const negative = value.startsWith("-");
  const [whole, fraction = ""] = (negative ? value.slice(1) : value).split(".");
  const amount = BigInt(whole) * BigInt(100) + BigInt(fraction.padEnd(2, "0"));
  return negative ? -amount : amount;
}

function validGroup(type: PropertyBusinessType, year: number, group: unknown): group is string {
  return typeof group === "string" && (type === "uk-property" ? group === "uk"
    : year === 2025 ? /^[A-Z]{3}$/.test(group) : isUuid(group) && group === group.toLowerCase());
}

// Extra values are separately evidenced; they are never inferred from transactions.
export function parsePropertyExtras(value: unknown, type: PropertyBusinessType, year: number):
  { ok: true; extras: PropertyExtra[] } | { ok: false; error: string } {
  if (!Array.isArray(value) || value.length > 100) return { ok: false, error: "Property supplementary values are invalid." };
  const allowed = type === "uk-property"
    ? ["taxDeducted", "rentsReceived", "amountClaimed", "broughtForward"]
    : ["foreignTaxPaidOrDeducted", "specialWithholdingTaxOrUkTaxPaid", "broughtForward", "foreignTaxCreditRelief"];
  const seen = new Set<string>();
  const extras: PropertyExtra[] = [];
  for (const item of value) {
    if (!item || typeof item !== "object" || Array.isArray(item)) return { ok: false, error: "Property supplementary values are invalid." };
    const record = item as Record<string, unknown>;
    if (!validGroup(type, year, record.group) || seen.has(record.group)
      || typeof record.note !== "string" || !record.note.trim() || record.note.length > 500
      || Object.keys(record).some((key) => key !== "group" && key !== "note" && !allowed.includes(key))
      || !allowed.some((key) => record[key] !== undefined)) {
      return { ok: false, error: "Each property supplementary entry needs a unique identifier, values and an explanation." };
    }
    for (const key of allowed) {
      if (record[key] === undefined) continue;
      if (key === "foreignTaxCreditRelief") {
        if (typeof record[key] !== "boolean") return { ok: false, error: "Foreign tax relief choice must be yes or no." };
      } else {
        const amount = pennies(record[key]);
        if (amount === undefined || amount < BigInt(0) || amount > maxPennies) {
          return { ok: false, error: "Supplementary amounts must be non-negative pounds and pence within HMRC's limit." };
        }
      }
    }
    seen.add(record.group);
    extras.push({ ...record, group: record.group, note: record.note.trim() } as PropertyExtra);
  }
  extras.sort((a, b) => a.group.localeCompare(b.group));
  return { ok: true, extras };
}

export function mapPropertyQuarterlyRecords(
  businessId: string, type: PropertyBusinessType, year: number, fromDate: string, toDate: string,
  rows: PropertyTotalRow[], extras: PropertyExtra[],
): { ok: true; payload: Record<string, unknown>; fingerprint: string; propertyCountries: Record<string, string[]> }
  | { ok: false; error: string } {
  const groups = new Map<string, Map<string, bigint>>();
  const countries: Record<string, Set<string>> = {};
  const canonical: string[][] = [];
  for (const row of rows) {
    if (row.recordType === null && row.category === null) continue;
    if ((row.recordType !== "income" && row.recordType !== "expense")
      || typeof row.category !== "string" || !RECORD_CATEGORIES[type][row.recordType].includes(row.category)
      || typeof row.recordCount !== "string" || !/^[1-9]\d*$/.test(row.recordCount)
      || typeof row.recordVersions !== "string" || !row.recordVersions) {
      return { ok: false, error: "Saved property records contain an unsupported category or invalid version data." };
    }
    const group = type === "uk-property" ? "uk" : year === 2025
      ? row.foreignPropertyCountryCode : row.foreignPropertyId?.toLowerCase();
    if (!validGroup(type, year, group)) {
      return { ok: false, error: year === 2025
        ? "Every foreign property record needs a country code for 2025-26."
        : "Every foreign property record needs an HMRC property ID for 2026-27 onward." };
    }
    if (type === "foreign-property" && row.foreignPropertyCountryCode) {
      if (!/^[A-Z]{3}$/.test(row.foreignPropertyCountryCode)) return { ok: false, error: "A foreign property country code is invalid." };
      (countries[group] ??= new Set()).add(row.foreignPropertyCountryCode);
    }
    const value = pennies(row.amountGbp);
    if (value === undefined) return { ok: false, error: "A property category total is outside HMRC's permitted range." };
    const key = `${row.recordType}:${row.category}`;
    const values = groups.get(group) ?? new Map<string, bigint>();
    values.set(key, (values.get(key) ?? BigInt(0)) + value);
    groups.set(group, values);
    canonical.push([group, row.foreignPropertyId ?? "", row.foreignPropertyCountryCode ?? "",
      row.recordType, row.category, row.recordCount, row.amountGbp, row.recordVersions]);
  }
  for (const extra of extras) if (!groups.has(extra.group)) groups.set(extra.group, new Map());
  if (type === "uk-property" && !groups.has("uk")) groups.set("uk", new Map());
  if (type === "foreign-property" && groups.size === 0) {
    return { ok: false, error: "At least one foreign property with records or supplementary values is required." };
  }
  const entries: Record<string, unknown>[] = [];
  for (const [group, totals] of [...groups.entries()].sort(([a], [b]) => a.localeCompare(b))) {
    const income: Record<string, unknown> = {};
    const expenses: Record<string, unknown> = {};
    for (const [key, amount] of totals) {
      const [recordType, category] = key.split(":");
      if (amount < -maxPennies || amount > maxPennies
        || ((recordType === "income" || category === "residentialFinancialCost") && amount < BigInt(0))) {
        return { ok: false, error: "A property category total is outside HMRC's permitted range." };
      }
      const number = Number(amount) / 100;
      if (type === "foreign-property" && category === "rentIncome") income.rentIncome = { rentAmount: number };
      else (recordType === "income" ? income : expenses)[category] = number;
    }
    const extra = extras.find((item) => item.group === group);
    if (extra) {
      if (extra.taxDeducted !== undefined) income.taxDeducted = Number(extra.taxDeducted);
      if (extra.rentsReceived !== undefined) income.rentARoom = { rentsReceived: Number(extra.rentsReceived) };
      if (extra.amountClaimed !== undefined) expenses.rentARoom = { amountClaimed: Number(extra.amountClaimed) };
      if (extra.broughtForward !== undefined) {
        expenses[type === "uk-property" ? "residentialFinancialCostsCarriedForward" : "broughtFwdResidentialFinancialCost"] = Number(extra.broughtForward);
      }
      for (const key of ["foreignTaxPaidOrDeducted", "specialWithholdingTaxOrUkTaxPaid", "foreignTaxCreditRelief"] as const) {
        if (extra[key] !== undefined) income[key] = typeof extra[key] === "boolean" ? extra[key] : Number(extra[key]);
      }
    }
    entries.push({
      ...(type === "foreign-property" ? { [year === 2025 ? "countryCode" : "propertyId"]: group } : {}),
      ...(Object.keys(income).length && { income }),
      ...(Object.keys(expenses).length && { expenses }),
    });
  }
  canonical.sort((a, b) => JSON.stringify(a).localeCompare(JSON.stringify(b)));
  const fingerprint = createHash("sha256").update(JSON.stringify([businessId, type, year, fromDate, toDate, canonical, extras])).digest("hex");
  return {
    ok: true,
    payload: { fromDate, toDate, [type === "uk-property" ? "ukProperty" : "foreignProperty"]: type === "uk-property" ? entries[0] : entries },
    fingerprint,
    propertyCountries: Object.fromEntries(Object.entries(countries).map(([id, values]) => [id, [...values].sort()])),
  };
}
