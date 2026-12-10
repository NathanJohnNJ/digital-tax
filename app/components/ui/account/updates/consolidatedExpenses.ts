// The form captures gross and disallowable expenses; HMRC asks for the allowable total.
export function allowableConsolidatedExpenses(gross: string, disallowable: string, allowNegative = false): number | undefined {
  function pennies(value: string): number | undefined {
    if (!(allowNegative ? /^-?\d{1,11}(?:\.\d{1,2})?$/ : /^\d{1,11}(?:\.\d{1,2})?$/).test(value)) return undefined;
    const negative = value.startsWith('-');
    const [whole, fraction = ''] = (negative ? value.slice(1) : value).split('.');
    const amount = Number(whole) * 100 + Number(fraction.padEnd(2, '0'));
    return amount <= 9999999999999 ? (negative ? -amount : amount) : undefined;
  }

  const grossPennies = pennies(gross);
  const disallowablePennies = pennies(disallowable);
  if (grossPennies === undefined || disallowablePennies === undefined
    || (grossPennies >= 0 && disallowablePennies >= 0 && disallowablePennies > grossPennies)
    || Math.abs(grossPennies - disallowablePennies) > 9999999999999) {
    return undefined;
  }
  return (grossPennies - disallowablePennies) / 100;
}
