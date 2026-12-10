import { describe, expect, it } from 'vitest';
import { RECORD_CATEGORIES } from '@/lib/digitalRecords';
import { supportsNegativeSelfEmploymentExpense } from '@/lib/selfEmploymentExpenseBounds';

describe('self-employment expense minima', () => {
  const legacyExpenses = [
    'costOfGoods', 'premisesRunningCosts', 'maintenanceCosts', 'interestOnBankOtherLoans',
    'financeCharges', 'irrecoverableDebts', 'professionalFees', 'depreciation',
  ];
  const legacyDisallowable = [
    'costOfGoods', 'premisesRunningCosts', 'maintenanceCosts', 'interestOnBankOtherLoans',
    'financeCharges', 'irrecoverableDebts', 'depreciation',
  ];
  it('uses the specific pre-2023–24 minima for every field', () => {
    for (const field of RECORD_CATEGORIES['self-employment'].expense) {
      expect(supportsNegativeSelfEmploymentExpense(2022, field)).toBe(legacyExpenses.includes(field));
      expect(supportsNegativeSelfEmploymentExpense(2022, `${field}Disallowable`, true)).toBe(legacyDisallowable.includes(field));
    }
    expect(supportsNegativeSelfEmploymentExpense(2022, 'consolidatedExpenses')).toBe(false);
  });
  it.each([2023, 2024, 2025, 2026])('permits signed amounts from %i onwards', (year) => {
    for (const field of RECORD_CATEGORIES['self-employment'].expense) {
      expect(supportsNegativeSelfEmploymentExpense(year, field)).toBe(true);
      expect(supportsNegativeSelfEmploymentExpense(year, `${field}Disallowable`, true)).toBe(true);
    }
    expect(supportsNegativeSelfEmploymentExpense(year, 'consolidatedExpenses')).toBe(true);
  });
});
