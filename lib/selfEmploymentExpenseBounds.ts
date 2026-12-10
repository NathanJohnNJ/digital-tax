// Self Employment Business v5 period schemas: before 2023–24 the negative
// minima differ between expenses and disallowable expenses. From 2023–24 all
// of these fields, including consolidated expenses, permit signed values.
const legacyNegativeExpenses = new Set([
  'costOfGoods', 'premisesRunningCosts', 'maintenanceCosts', 'interestOnBankOtherLoans',
  'financeCharges', 'irrecoverableDebts', 'professionalFees', 'depreciation',
]);
const legacyNegativeDisallowable = new Set([
  'costOfGoodsDisallowable', 'premisesRunningCostsDisallowable', 'maintenanceCostsDisallowable',
  'interestOnBankOtherLoansDisallowable', 'financeChargesDisallowable',
  'irrecoverableDebtsDisallowable', 'depreciationDisallowable',
]);

export function supportsNegativeSelfEmploymentExpense(startYear: number, field: string, disallowable = false): boolean {
  return startYear >= 2023 || (disallowable ? legacyNegativeDisallowable : legacyNegativeExpenses).has(field);
}
