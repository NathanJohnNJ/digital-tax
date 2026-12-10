import { isIsoDate, isRecord } from './hmrcValidation';

const maxAmount = 99999999999.99;
const adjustmentFields = [
  'includedNonTaxableProfits', 'basisAdjustment', 'averagingAdjustment', 'accountingAdjustment',
  'outstandingBusinessIncome', 'balancingChargeBpra', 'balancingChargeOther', 'goodsAndServicesOwnUse',
];
const allowanceFields = [
  'tradingIncomeAllowance', 'annualInvestmentAllowance', 'capitalAllowanceMainPool',
  'capitalAllowanceSpecialRatePool', 'businessPremisesRenovationAllowance', 'enhancedCapitalAllowance',
  'allowanceOnSales', 'capitalAllowanceSingleAssetPool', 'zeroEmissionsCarAllowance',
];
const buildingFields = ['structuredBuildingAllowance', 'enhancedStructuredBuildingAllowance'];
const exemptionReasons = [
  'non-resident', 'trustee', 'diver', 'ITTOIA-2005', 'over-state-pension-age', 'under-16',
];
const buildingText = /^[0-9a-zA-ZÀ-˿’{}\- _&`():.'^]{1,90}$/u;

function hasOnlyKeys(value: Record<string, unknown>, keys: readonly string[]): boolean {
  return Object.keys(value).every((key) => keys.includes(key));
}

function validAmount(value: unknown, min = 0, max = maxAmount): boolean {
  return typeof value === 'number' && Number.isFinite(value)
    && value >= min && value <= max
    && /^-?\d+(?:\.\d{1,2})?$/.test(String(value));
}

function validBuildingText(value: unknown): boolean {
  return typeof value === 'string' && value.trim().length > 0 && buildingText.test(value);
}

export function validBuildingAllowance(value: unknown): boolean {
  if (!isRecord(value) || !hasOnlyKeys(value, ['amount', 'building', 'firstYear'])
    || !validAmount(value.amount) || !isRecord(value.building)) return false;
  const building = value.building;
  if (!hasOnlyKeys(building, ['name', 'number', 'postcode'])
    || !validBuildingText(building.postcode)
    || (building.name === undefined && building.number === undefined)
    || (building.name !== undefined && !validBuildingText(building.name))
    || (building.number !== undefined && !validBuildingText(building.number))) return false;
  if (value.firstYear !== undefined) {
    const firstYear = value.firstYear;
    if (!isRecord(firstYear) || !hasOnlyKeys(firstYear, ['qualifyingDate', 'qualifyingAmountExpenditure'])
      || !isIsoDate(firstYear.qualifyingDate) || !validAmount(firstYear.qualifyingAmountExpenditure)) return false;
  }
  return true;
}

export function validateAnnualSubmission(value: unknown, taxYear: string): string | undefined {
  if (!isRecord(value) || Object.keys(value).length === 0
    || !hasOnlyKeys(value, ['adjustments', 'allowances', 'nonFinancials'])) {
    return 'Annual summary must contain supported annual summary data.';
  }
  const year = Number(taxYear.slice(0, 4));
  if (value.adjustments !== undefined) {
    const fields = [...adjustmentFields];
    if (year <= 2023) fields.push('overlapReliefUsed');
    if (year >= 2024) fields.push('transitionProfitAmount', 'transitionProfitAccelerationAmount');
    if (year >= 2026) fields.push('adjustmentToProfitsForClass4');
    if (!isRecord(value.adjustments) || !hasOnlyKeys(value.adjustments, fields)) {
      return 'Annual adjustments contain unsupported fields for this tax year.';
    }
    for (const [field, amount] of Object.entries(value.adjustments)) {
      const min = field === 'basisAdjustment' || field === 'averagingAdjustment' ? -maxAmount : 0;
      if (!validAmount(amount, min)) return `Annual adjustment ${field} must be a valid amount with at most two decimal places.`;
    }
    if (value.adjustments.transitionProfitAccelerationAmount !== undefined
      && value.adjustments.transitionProfitAmount === undefined) {
      return 'Transition profit acceleration requires a transition profit amount.';
    }
  }
  if (value.allowances !== undefined) {
    const fields = [...allowanceFields, ...buildingFields];
    if (year <= 2024) fields.push('zeroEmissionsGoodsVehicleAllowance', 'electricChargePointAllowance');
    if (year >= 2026) fields.push('firstYearAllowanceOnPlantAndMachinery');
    if (!isRecord(value.allowances) || !hasOnlyKeys(value.allowances, fields)) {
      return 'Annual allowances contain unsupported fields for this tax year.';
    }
    if (value.allowances.tradingIncomeAllowance !== undefined && Object.keys(value.allowances).length > 1) {
      return 'Trading income allowance cannot be submitted with other allowances.';
    }
    for (const [field, amount] of Object.entries(value.allowances)) {
      if (buildingFields.includes(field)) {
        if (!Array.isArray(amount) || !amount.every(validBuildingAllowance)) {
          return `Annual allowance ${field} contains invalid building details.`;
        }
      } else if (!validAmount(amount, 0, field === 'tradingIncomeAllowance' ? 1000 : maxAmount)) {
        return `Annual allowance ${field} must be a valid amount with at most two decimal places.`;
      }
    }
  }
  if (value.nonFinancials !== undefined) {
    const fields = year < 2026
      ? ['class4NicsExemptionReason', 'businessDetailsChangedRecently']
      : ['class4NicsExemptionReason'];
    if (!isRecord(value.nonFinancials) || !hasOnlyKeys(value.nonFinancials, fields)
      || (value.nonFinancials.businessDetailsChangedRecently !== undefined
        && typeof value.nonFinancials.businessDetailsChangedRecently !== 'boolean')
      || (value.nonFinancials.class4NicsExemptionReason !== undefined
        && (typeof value.nonFinancials.class4NicsExemptionReason !== 'string'
          || !exemptionReasons.includes(value.nonFinancials.class4NicsExemptionReason)))) {
      return 'Annual non-financial details are invalid for this tax year.';
    }
  }
  return undefined;
}
