// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import AccountingType from '@/app/components/ui/account/taxReturn/AccountingType';

vi.mock('@/client/fraud/clientData', () => ({ buildClientPayload: vi.fn().mockResolvedValue({}) }));
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

describe('Accounting type', () => {
  it('requires an explained confirmation before updating the HMRC Sandbox election', async () => {
    vi.stubGlobal('fetch', vi.fn()
      .mockResolvedValueOnce(Response.json({ accountingType: 'CASH' }))
      .mockResolvedValueOnce(Response.json({ success: true }))
      .mockResolvedValueOnce(Response.json({ submissions: [] })));
    render(<AccountingType nino="AA123456A" businessId="XAIS12345678910" taxYear="2025-26" />);
    fireEvent.click(screen.getByRole('button', { name: 'Retrieve HMRC accounting type' }));
    expect(await screen.findByText(/HMRC currently records: cash basis/)).toBeInTheDocument();
    const submit = screen.getByRole('button', { name: 'Update accounting type' });
    expect(submit).toBeDisabled();
    fireEvent.change(screen.getByLabelText('Accounting type'), { target: { value: 'ACCRUAL' } });
    fireEvent.change(screen.getByLabelText('Reason for update or reconciliation'), { target: { value: 'Eligible and reviewed' } });
    fireEvent.click(screen.getByRole('checkbox', { name: /I confirm/ }));
    fireEvent.click(submit);
    await waitFor(() => expect(fetch).toHaveBeenCalledTimes(3));
    const sent = JSON.parse(String(vi.mocked(fetch).mock.calls[1][1]?.body));
    expect(sent).toMatchObject({ action: 'update', accountingType: 'ACCRUAL', note: 'Eligible and reviewed', confirm: true });
    expect(await screen.findByText(/Accounting type updated/)).toBeInTheDocument();
  });
});
