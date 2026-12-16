import { isRecord } from "@/app/api/utils/hmrcValidation";

export type ReconciliationDifference = {
  path: string;
  left: number | boolean | null;
  right: number | boolean | null;
  delta: number | null;
};

function flatten(value: unknown, prefix = "", out: Record<string, number | boolean> = {}) {
  if (typeof value === "number" && Number.isFinite(value)) out[prefix] = value;
  else if (typeof value === "boolean") out[prefix] = value;
  else if (isRecord(value)) {
    for (const [key, child] of Object.entries(value)) {
      const path = prefix ? `${prefix}.${key}` : key;
      flatten(child, path, out);
    }
  }
  return out;
}

export function reconciliationDifferences(left: unknown, right: unknown): ReconciliationDifference[] {
  const leftValues = flatten(left);
  const rightValues = flatten(right);
  const paths = [...new Set([...Object.keys(leftValues), ...Object.keys(rightValues)])].sort();
  const excluded = new Set(["periodDates", "fromDate", "toDate"]);
  const differences: ReconciliationDifference[] = [];
  for (const path of paths) {
    if (excluded.has(path) || path.endsWith(".periodStartDate") || path.endsWith(".periodEndDate")) continue;
    const a = leftValues[path];
    const b = rightValues[path];
    if (a === b) continue;
    if (typeof a === "number" && typeof b === "number") {
      differences.push({ path, left: a, right: b, delta: b - a });
    } else {
      differences.push({ path, left: a ?? null, right: b ?? null, delta: null });
    }
  }
  return differences;
}
