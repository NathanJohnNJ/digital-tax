// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import Page from '@/app/(pages)/account/taxReturn/page';

vi.mock('@/app/components/ui/account/taxReturn/AnnualSummary', () => ({ default: () => <div>Self annual</div> }));
vi.mock('@/app/components/ui/account/taxReturn/AccountingType', () => ({ default: () => <div>Accounting type</div> }));
vi.mock('@/app/components/ui/account/taxReturn/BusinessSourceSummary', () => ({ default: () => <div>Business summary</div> }));
vi.mock('@/app/components/ui/account/taxReturn/PropertyAnnualSummary', async () => {
  const { useState } = await import('react');
  return { default: () => {
    const [value, setValue] = useState(0);
    return <button onClick={() => setValue(value + 1)}>Property annual {value}</button>;
  } };
});

afterEach(() => { cleanup(); vi.restoreAllMocks(); });

async function page(type: string, endDate = '2026-04-05') {
  return Page({ searchParams: Promise.resolve({ nino: 'AA123456A', businessId: 'XAIS12345678910',
    businessType: type, startDate: '2025-04-06', endDate }) });
}

describe('year-end sibling identity', () => {
  it.each(['uk-property', 'foreign-property'])('renders %s annual, accounting and BSAS without duplicate keys', async (type) => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const { rerender } = render(await page(type));
    expect(screen.getByRole('button', { name: 'Property annual 0' })).toBeInTheDocument();
    expect(screen.getByText('Accounting type')).toBeInTheDocument();
    expect(screen.getByText('Business summary')).toBeInTheDocument();
    expect(error.mock.calls.some((args) => args.some((arg) => typeof arg === 'string' && /same key|unique.*key/i.test(arg)))).toBe(false);
    fireEvent.click(screen.getByRole('button', { name: 'Property annual 0' }));
    rerender(await page(type));
    expect(screen.getByRole('button', { name: 'Property annual 1' })).toBeInTheDocument();
    rerender(await page(type, '2027-04-05'));
    expect(screen.getByRole('button', { name: 'Property annual 0' })).toBeInTheDocument();
  });
});
