import { isIsoDate } from "@/lib/digitalRecords";
import { isValidTaxYear } from "@/app/api/utils/hmrcValidation";

// HMRC validates the business's reporting election, commencement, cessation,
// latency, advance-submission and amendment rules. The local boundary only
// checks a plausible range and must not assert that a selection is an obligation.
export function isQuarterlyReportingRange(taxYear: unknown, fromDate: unknown, toDate: unknown): boolean {
  if (!isValidTaxYear(taxYear) || !isIsoDate(fromDate) || !isIsoDate(toDate) || fromDate > toDate) return false;
  const start = Number(taxYear.slice(0, 4));
  if (start >= 2025) return fromDate >= `${start}-04-01` && toDate <= `${start + 1}-04-05`;
  return toDate >= `${start}-04-06` && toDate <= `${start + 1}-04-05`;
}
