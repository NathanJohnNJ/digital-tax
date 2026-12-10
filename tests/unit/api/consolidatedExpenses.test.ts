import { describe, expect, it } from 'vitest';
import { allowableConsolidatedExpenses } from '@/app/components/ui/account/updates/consolidatedExpenses';

describe('consolidated allowable expenses', () => {
  it.each([
    ['0.30', '0.20', 0.10],
    ['400.50', '25.25', 375.25],
    ['10', '10.00', 0],
    ['99999999999.99', '0', 99999999999.99],
  ])('subtracts %s and %s exactly', (gross, disallowable, expected) => {
    expect(allowableConsolidatedExpenses(gross, disallowable)).toBe(expected);
  });
  it.each([
    ['1.00', '1.01'], ['-1', '0'], ['1.001', '0'], ['', '0'],
    ['100000000000', '0'], ['1', 'NaN'],
  ])('rejects invalid totals %s and %s', (gross, disallowable) => {
    expect(allowableConsolidatedExpenses(gross, disallowable)).toBeUndefined();
  });
  it.each([
    ['-0.30', '-0.20', -0.10],
    ['-10', '0', -10],
    ['10', '-2', 12],
  ])('supports signed cumulative amounts %s and %s', (gross, disallowable, expected) => {
    expect(allowableConsolidatedExpenses(gross, disallowable, true)).toBe(expected);
  });
  it('rejects an allowable result outside the HMRC range', () => {
    expect(allowableConsolidatedExpenses('99999999999.99', '-0.01', true)).toBeUndefined();
  });
});
