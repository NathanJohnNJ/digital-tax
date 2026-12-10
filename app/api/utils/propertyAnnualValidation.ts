import { isUuid } from '@/lib/digitalRecords';
import { isRecord } from './hmrcValidation';
import { validBuildingAllowance } from './annualSubmissionValidation';

export type PropertyBusinessType = 'uk-property' | 'foreign-property';
const max = 99999999999.99;
const buildingFields = ['structuredBuildingAllowance', 'enhancedStructuredBuildingAllowance'];
const commonAllowances = ['annualInvestmentAllowance', 'costOfReplacingDomesticItems', 'otherCapitalAllowance', 'zeroEmissionsCarAllowance', 'propertyIncomeAllowance', 'structuredBuildingAllowance'];

function only(value: Record<string, unknown>, fields: string[]) {
  return Object.keys(value).every((key) => fields.includes(key));
}
function amount(value: unknown, maximum = max) {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 && value <= maximum
    && /^\d+(?:\.\d{1,2})?$/.test(String(value));
}
function property(value: unknown, type: PropertyBusinessType, year: number, identity?: string): boolean {
  if (!isRecord(value) || !only(value, ['adjustments', 'allowances', ...(identity ? [identity] : [])])) return false;
  if (value.adjustments !== undefined) {
    if (!isRecord(value.adjustments)) return false;
    const fields = type === 'uk-property'
      ? ['balancingCharge', 'privateUseAdjustment', 'businessPremisesRenovationAllowanceBalancingCharges', 'nonResidentLandlord', 'rentARoom']
      : ['balancingCharge', 'privateUseAdjustment'];
    if (!only(value.adjustments, fields)) return false;
    if (type === 'uk-property' && typeof value.adjustments.nonResidentLandlord !== 'boolean') return false;
    for (const [key, item] of Object.entries(value.adjustments)) {
      if (key === 'nonResidentLandlord') continue;
      if (key === 'rentARoom') {
        if (!isRecord(item) || !only(item, ['jointlyLet']) || typeof item.jointlyLet !== 'boolean') return false;
      } else if (!amount(item)) return false;
    }
  }
  if (value.allowances !== undefined) {
    if (!isRecord(value.allowances)) return false;
    const fields = [...commonAllowances, ...(type === 'uk-property'
      ? ['businessPremisesRenovationAllowance', 'enhancedStructuredBuildingAllowance', ...(year >= 2026 ? ['firstYearAllowanceOnPlantAndMachinery'] : [])] : [])];
    if (!only(value.allowances, fields)) return false;
    if (value.allowances.propertyIncomeAllowance !== undefined
      && (Object.keys(value.allowances).length > 1 || (isRecord(value.adjustments) && value.adjustments.privateUseAdjustment !== undefined))) return false;
    for (const [key, item] of Object.entries(value.allowances)) {
      if (buildingFields.includes(key)) {
        if (!Array.isArray(item) || !item.every(validBuildingAllowance)) return false;
      } else if (!amount(item, key === 'propertyIncomeAllowance' ? 1000 : max)) return false;
    }
  }
  return true;
}

// Only the current property business schemas are supported; legacy FHL schemas differ.
export function validatePropertyAnnualSubmission(value: unknown, type: PropertyBusinessType, taxYear: string): string | undefined {
  const year = Number(taxYear.slice(0, 4));
  if (year < 2025 || !isRecord(value)) return 'Property annual summary is invalid or unsupported for this tax year.';
  if (type === 'uk-property') {
    if (!only(value, ['ukProperty']) || !property(value.ukProperty, type, year)) return 'UK property annual summary is invalid.';
  } else {
    if (!only(value, ['foreignProperty']) || !Array.isArray(value.foreignProperty) || value.foreignProperty.length === 0)
      return 'Foreign property annual summary is invalid.';
    const identity = year === 2025 ? 'countryCode' : 'propertyId';
    const seen = new Set<string>();
    for (const item of value.foreignProperty) {
      if (!isRecord(item) || !property(item, type, year, identity)) return 'Foreign property annual summary is invalid.';
      const id = item[identity];
      if (typeof id !== 'string' || (year === 2025 ? !/^[A-Z]{3}$/.test(id) : !isUuid(id))
        || seen.has(id.toLowerCase())) return 'Foreign property identity is invalid or duplicated.';
      seen.add(id.toLowerCase());
    }
  }
  return undefined;
}

export function propertyAnnualResponseToSubmission(value: unknown, type: PropertyBusinessType, taxYear: string): Record<string, unknown> | undefined {
  if (!isRecord(value) || typeof value.submittedOn !== 'string' || Number.isNaN(Date.parse(value.submittedOn))
    || !only(value, ['submittedOn', type === 'uk-property' ? 'ukProperty' : 'foreignProperty'])) return undefined;
  const { submittedOn: _submittedOn, ...submission } = value;
  return validatePropertyAnnualSubmission(submission, type, taxYear) ? undefined : submission;
}
