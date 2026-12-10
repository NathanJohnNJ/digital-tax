import { isRecord } from '@/app/api/utils/hmrcValidation';

// An empty foreign adjustments object has been observed in an unadjusted
// Sandbox response. It is only a candidate: the server must check the list.
export function isBsasAdjustmentCandidate(value: unknown, businessType: string): boolean {
  if (!isRecord(value) || !isRecord(value.metadata) || value.metadata.summaryStatus !== 'valid'
    || value.metadata.adjustedDateTime !== undefined || value.adjustedSummaryCalculation !== undefined) return false;
  return value.adjustments === undefined
    || (businessType === 'foreign-property' && isRecord(value.adjustments) && Object.keys(value.adjustments).length === 0);
}

export function hasEmptyForeignAdjustments(value: unknown, businessType: string): boolean {
  return businessType === 'foreign-property' && isRecord(value) && isRecord(value.adjustments)
    && Object.keys(value.adjustments).length === 0;
}
