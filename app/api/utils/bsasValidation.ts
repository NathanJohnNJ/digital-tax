import { createHash } from "node:crypto";
import { isRecord, isValidCalculationId } from "@/app/api/utils/hmrcValidation";

type Summary = {
  metadata: Record<string, unknown>;
  inputs: Record<string, unknown>;
  adjustableSummaryCalculation: Record<string, unknown>;
  adjustments?: Record<string, unknown>;
  adjustedSummaryCalculation?: Record<string, unknown>;
};

export function isBsasSummary(value: unknown, calculationId: string, businessId: string, year: string, nino: string): value is Summary {
  return isRecord(value) && isRecord(value.metadata) && isRecord(value.inputs)
    && value.metadata.calculationId === calculationId && value.metadata.nino === nino
    && value.metadata.taxYear === year && ["valid", "invalid", "superseded"].includes(String(value.metadata.summaryStatus))
    && typeof value.metadata.requestedDateTime === "string" && !Number.isNaN(Date.parse(value.metadata.requestedDateTime))
    && value.inputs.businessId === businessId && isRecord(value.adjustableSummaryCalculation)
    && (value.adjustments === undefined || isRecord(value.adjustments))
    && (value.adjustedSummaryCalculation === undefined || isRecord(value.adjustedSummaryCalculation));
}

export function bsasSummaryFingerprint(value: Summary): string {
  return createHash("sha256").update(JSON.stringify([
    value.metadata.calculationId, value.metadata.requestedDateTime, value.metadata.summaryStatus, value.metadata.adjustedDateTime ?? null,
    value.inputs.submissionPeriod ?? null, value.adjustableSummaryCalculation, value.adjustments ?? null,
  ])).digest("hex");
}

export function isBsasList(value: unknown, businessId: string, type: string, year: string): boolean {
  return isRecord(value) && Array.isArray(value.businessSources) && value.businessSources.every((source: unknown) =>
    isRecord(source) && source.businessId === businessId && source.typeOfBusiness === type && source.taxYear === year
    && isRecord(source.accountingPeriod) && Array.isArray(source.summaries)
    && source.summaries.every((summary: unknown) =>
      isRecord(summary) && isValidCalculationId(summary.calculationId)
      && typeof summary.requestedDateTime === "string" && !Number.isNaN(Date.parse(summary.requestedDateTime))
      && ["valid", "invalid", "superseded"].includes(String(summary.summaryStatus))
      && typeof summary.adjustedSummary === "boolean"));
}

// Call only after isBsasList. Duplicate, absent or contradictory matches fail closed.
export function listConfirmsUnadjusted(value: unknown, calculationId: string, requestedDateTime: unknown): boolean {
  if (!isRecord(value) || !Array.isArray(value.businessSources)) return false;
  const matches = value.businessSources.flatMap((source: unknown) =>
    isRecord(source) && Array.isArray(source.summaries) ? source.summaries.filter((summary: unknown) =>
      isRecord(summary) && summary.calculationId === calculationId) : []);
  if (matches.length !== 1 || !isRecord(matches[0])) return false;
  const item = matches[0];
  return item.summaryStatus === "valid" && item.adjustedSummary === false && item.adjustedDateTime === undefined
    && typeof requestedDateTime === "string" && typeof item.requestedDateTime === "string"
    && Date.parse(requestedDateTime) === Date.parse(item.requestedDateTime);
}
