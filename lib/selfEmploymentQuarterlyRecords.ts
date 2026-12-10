import { createHash } from "node:crypto";
import { RECORD_CATEGORIES } from "@/lib/digitalRecords";
import { supportsNegativeSelfEmploymentExpense } from "@/lib/selfEmploymentExpenseBounds";

type TotalRow = {
  recordType: string | null;
  category: string | null;
  recordCount: string;
  amountGbp: string;
  recordVersions: string | null;
};

const maxPennies = BigInt("9999999999999");

function pennies(value: string): bigint | undefined {
  if (!/^-?\d+(?:\.\d{1,2})?$/.test(value)) return undefined;
  const negative = value.startsWith("-");
  const [whole, fraction = ""] = (negative ? value.slice(1) : value).split(".");
  const result = BigInt(whole) * BigInt(100) + BigInt(fraction.padEnd(2, "0"));
  return negative ? -result : result;
}

export type QuarterlyAdjustment = {
  section: "income" | "expense" | "disallowable";
  category: string;
  amount: string;
  explanation: string;
};

export function parseQuarterlyAdjustments(value: unknown, startYear: number):
  { ok: true; adjustments: QuarterlyAdjustment[] } | { ok: false; error: string } {
  if (value === undefined) return { ok: true, adjustments: [] };
  if (!Array.isArray(value) || value.length > 50) return { ok: false, error: "Adjustments must be a list of at most 50 explained changes." };
  const adjustments: QuarterlyAdjustment[] = [];
  const seen = new Set<string>();
  for (const item of value) {
    if (typeof item !== "object" || item === null || Array.isArray(item)) return { ok: false, error: "An adjustment is invalid." };
    const line = item as Record<string, unknown>;
    if (Object.keys(line).some((key) => !["section", "category", "amount", "explanation"].includes(key))
      || (line.section !== "income" && line.section !== "expense" && line.section !== "disallowable")
      || typeof line.category !== "string" || typeof line.amount !== "string" || !/^-?\d{1,11}(?:\.\d{1,2})?$/.test(line.amount)
      || typeof line.explanation !== "string" || !line.explanation.trim() || line.explanation.trim().length > 500) {
      return { ok: false, error: "Each adjustment needs a category, signed amount and explanation." };
    }
    const validCategory = line.section === "income"
      ? RECORD_CATEGORIES["self-employment"].income.includes(line.category)
        || (startYear >= 2023 && line.category === "taxTakenOffTradingIncome")
      : RECORD_CATEGORIES["self-employment"].expense.includes(line.category);
    const amount = pennies(line.amount);
    const key = `${line.section}:${line.category}`;
    if (!validCategory || amount === undefined || amount === BigInt(0) || amount > maxPennies || amount < -maxPennies || seen.has(key)) {
      return { ok: false, error: "An adjustment category or amount is invalid or duplicated." };
    }
    seen.add(key);
    adjustments.push({ section: line.section, category: line.category, amount: line.amount, explanation: line.explanation.trim() });
  }
  adjustments.sort((a, b) => a.section.localeCompare(b.section) || a.category.localeCompare(b.category));
  return { ok: true, adjustments };
}

/**
 * Converts gross record category totals to the cumulative itemised quarterly
 * schema. It does not determine deductibility or create tax adjustments.
 */
export function mapSelfEmploymentQuarterlyRecords(
  businessId: string,
  fromDate: string,
  toDate: string,
  rows: TotalRow[],
  options?: { startYear: number; adjustments: QuarterlyAdjustment[] },
): { ok: true; payload: Record<string, unknown>; fingerprint: string }
  | { ok: false; error: string } {
  const income: Record<string, number> = { turnover: 0, other: 0 };
  const expenses: Record<string, number> = Object.fromEntries(
    RECORD_CATEGORIES["self-employment"].expense.map((category) => [category, 0]),
  );
  const disallowable: Record<string, number> = {};
  const seen = new Set<string>();
  const canonical: string[][] = [];

  for (const row of rows) {
    if (row.recordType === null && row.category === null) continue;
    if ((row.recordType !== "income" && row.recordType !== "expense")
      || typeof row.category !== "string"
      || !RECORD_CATEGORIES["self-employment"][row.recordType].includes(row.category)
      || typeof row.recordCount !== "string" || !/^[1-9]\d*$/.test(row.recordCount)
      || typeof row.recordVersions !== "string" || row.recordVersions.length === 0) {
      return { ok: false, error: "Saved records contain an unsupported category or invalid version data." };
    }
    const key = `${row.recordType}:${row.category}`;
    if (seen.has(key)) return { ok: false, error: "Saved record totals contain duplicate categories." };
    seen.add(key);
    const amount = pennies(row.amountGbp);
    if (amount === undefined || amount < -maxPennies || amount > maxPennies
      || (row.recordType === "income" && amount < BigInt(0))) {
      return { ok: false, error: "A saved record category total is outside HMRC's permitted range." };
    }
    (row.recordType === "income" ? income : expenses)[row.category] = Number(amount) / 100;
    canonical.push([row.recordType, row.category, row.recordCount, row.amountGbp, row.recordVersions]);
  }
  const startYear = options?.startYear ?? Number(fromDate.slice(0, 4));
  const adjustments = options?.adjustments ?? [];
  for (const line of adjustments) {
    const recordType = line.section === "income" ? "income" : "expense";
    if (line.category !== "taxTakenOffTradingIncome" && !seen.has(`${recordType}:${line.category}`)) {
      return { ok: false, error: "An adjustment must relate to a saved record category. Add missing transactions as digital records." };
    }
    const target = line.section === "income" ? income : line.section === "expense" ? expenses : disallowable;
    const field = line.section === "disallowable" ? `${line.category}Disallowable` : line.category;
    const current = pennies(String((target[field] ?? 0).toFixed(2)))!;
    const amount = pennies(line.amount)!;
    const total = current + amount;
    const allowNegative = line.section === "income" ? false : supportsNegativeSelfEmploymentExpense(startYear, field, line.section === "disallowable");
    if (total > maxPennies || total < (allowNegative ? -maxPennies : BigInt(0))) {
      return { ok: false, error: "An adjusted category total is outside HMRC's permitted range." };
    }
    target[field] = Number(total) / 100;
  }
  for (const [field, value] of Object.entries(expenses)) {
    if (value < 0 && !supportsNegativeSelfEmploymentExpense(startYear, field)) {
      return { ok: false, error: "A saved expense total is outside the permitted range for this tax year." };
    }
  }
  canonical.sort((a, b) => a[0].localeCompare(b[0]) || a[1].localeCompare(b[1]));
  const fingerprint = createHash("sha256")
    .update(JSON.stringify([businessId, fromDate, toDate, canonical, ...(adjustments.length ? [adjustments] : [])]))
    .digest("hex");
  return {
    ok: true,
    payload: {
      periodDates: { periodStartDate: fromDate, periodEndDate: toDate },
      periodIncome: income,
      periodExpenses: expenses,
      ...(Object.keys(disallowable).length && { periodDisallowableExpenses: disallowable }),
    },
    fingerprint,
  };
}
