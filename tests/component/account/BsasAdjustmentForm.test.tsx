// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import BsasAdjustmentForm from '@/app/components/ui/account/taxReturn/BsasAdjustmentForm';

vi.mock('@/client/fraud/clientData', () => ({ buildClientPayload: vi.fn().mockResolvedValue({}) }));
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

describe('BSAS adjustment form', () => {
  it.each(['uk-property', 'foreign-property'] as const)('shows the finance-cost boundary for %s without changing existing styles', (businessType) => {
    const props = { nino: 'AA123456A', businessId: 'XAIS12345678910', businessType,
      calculationId: '717f3a7a-db8e-11e9-8a34-2a2ae2dbcce4', summaryFingerprint: 'a'.repeat(64), summary: {}, adjustable: true };
    const { rerender } = render(<BsasAdjustmentForm {...props} taxYear="2025-26" />);
    expect(screen.getByText(/2025–26 BSAS residential finance-cost adjustments can be accepted but are not reflected/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Add adjustment' }));
    fireEvent.change(screen.getByLabelText('Adjustment section'), { target: { value: 'expenses' } });
    expect(screen.getByRole('option', { name: 'residentialFinancialCost' })).toBeInTheDocument();
    rerender(<BsasAdjustmentForm {...props} taxYear="2026-27" />);
    expect(screen.getByText(/2026–27 onward, change current residential finance costs/)).toBeInTheDocument();
    expect(screen.queryByRole('option', { name: 'residentialFinancialCost' })).not.toBeInTheDocument();
  });

  it('does not present a numeric comparison when the summary period differs', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValueOnce(Response.json({ submissions: [{
      submissionId: 'snapshot', fromDate: '2025-04-06', toDate: '2026-04-05', outcome: 'succeeded',
      payload: { periodDates: { periodStartDate: '2025-04-06', periodEndDate: '2026-04-05' }, periodIncome: { turnover: 100 } },
    }] })));
    render(<BsasAdjustmentForm nino="AA123456A" businessId="XAIS12345678910" businessType="self-employment" taxYear="2025-26"
      calculationId="717f3a7a-db8e-11e9-8a34-2a2ae2dbcce4" summaryFingerprint={'a'.repeat(64)}
      summary={{ inputs: { submissionPeriod: { startDate: '2025-04-06', endDate: '2025-12-31' } }, adjustableSummaryCalculation: { totalIncome: 100 } }} adjustable />);
    fireEvent.click(screen.getByRole('button', { name: 'Review latest quarterly snapshot' }));
    expect(await screen.findByText(/Income: Comparison unavailable/)).toBeInTheDocument();
    expect(screen.getByText(/not a reconciliation or a test of correctness/)).toBeInTheDocument();
  });

  it.each([
    ['received', true],
    ['not-received', false],
  ])('only offers a checked-received uncertain snapshot (%s)', async (decision, eligible) => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValueOnce(Response.json({ submissions: [{
      submissionId: 'snapshot', fromDate: '2025-04-06', toDate: '2026-04-05', outcome: 'unknown',
      reconciliation: { decision, note: 'Checked HMRC' },
      payload: { periodDates: { periodStartDate: '2025-04-06', periodEndDate: '2026-04-05' }, periodIncome: { turnover: 100 } },
    }] })));
    render(<BsasAdjustmentForm nino="AA123456A" businessId="XAIS12345678910" businessType="self-employment" taxYear="2025-26"
      calculationId="717f3a7a-db8e-11e9-8a34-2a2ae2dbcce4" summaryFingerprint={'a'.repeat(64)}
      summary={{ inputs: { submissionPeriod: { startDate: '2025-04-06', endDate: '2026-04-05' } }, adjustableSummaryCalculation: { totalIncome: 100 } }} adjustable />);
    fireEvent.click(screen.getByRole('button', { name: 'Review latest quarterly snapshot' }));
    if (eligible) expect(await screen.findByText(/not proof which attempt HMRC received/)).toBeInTheDocument();
    else expect(await screen.findByText(/No successful or checked-received quarterly submission found/)).toBeInTheDocument();
  });

  it('requires traditional accounting for an accrual and submits explained changes after reviewing the quarterly snapshot', async () => {
    vi.stubGlobal('fetch', vi.fn()
      .mockResolvedValueOnce(Response.json({ submissions: [{ submissionId: '11111111-1111-4111-8111-111111111111', fromDate: '2025-04-06', toDate: '2026-04-05', outcome: 'succeeded', payload: { periodDates: { periodStartDate: '2025-04-06', periodEndDate: '2026-04-05' }, periodIncome: { turnover: 100 } } }] }))
      .mockResolvedValueOnce(Response.json({ success: true })));
    render(<BsasAdjustmentForm nino="AA123456A" businessId="XAIS12345678910" businessType="self-employment" taxYear="2025-26" calculationId="717f3a7a-db8e-11e9-8a34-2a2ae2dbcce4" summaryFingerprint={'a'.repeat(64)} summary={{ inputs: { submissionPeriod: { startDate: '2025-04-06', endDate: '2026-04-05' } }, adjustableSummaryCalculation: { totalIncome: 110 } }} adjustable />);
    fireEvent.click(screen.getByRole('button', { name: 'Add adjustment' }));
    fireEvent.change(screen.getByLabelText('Adjustment section'), { target: { value: 'expenses' } });
    fireEvent.change(screen.getByLabelText('HMRC category'), { target: { value: 'adminCosts' } });
    fireEvent.change(screen.getByLabelText('Change in pounds'), { target: { value: '-10' } });
    fireEvent.change(screen.getByLabelText('Reason type'), { target: { value: 'accounting' } });
    fireEvent.change(screen.getByLabelText('Explanation'), { target: { value: 'Prepayment' } });
    expect(screen.getByRole('alert')).toHaveTextContent('accounting basis');
    fireEvent.change(screen.getByLabelText('Accounting basis'), { target: { value: 'traditional' } });
    fireEvent.click(screen.getByRole('button', { name: 'Review latest quarterly snapshot' }));
    expect(await screen.findByText(/11111111-1111-4111-8111-111111111111/)).toBeInTheDocument();
    expect(screen.getByText(/reported quarterly subtotal £100.00; original HMRC total £110.00; HMRC minus subtotal £10.00/)).toBeInTheDocument();
    expect(screen.getByText(/Expenses: Comparison unavailable/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Submit adjustments to HMRC Sandbox' })).toBeDisabled();
    expect(screen.getByText(/31 March date alone does not prove/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('checkbox', { name: /I checked that this is the final quarterly update/ }));
    fireEvent.click(screen.getByRole('button', { name: 'Submit adjustments to HMRC Sandbox' }));
    await waitFor(() => expect(fetch).toHaveBeenCalledTimes(2));
    const body = JSON.parse(String(vi.mocked(fetch).mock.calls[1][1]?.body));
    expect(body).toMatchObject({ accountingBasis: 'traditional', confirm: true, lines: [{ section: 'expenses', field: 'adminCosts', amount: '-10', reason: 'accounting', explanation: 'Prepayment' }] });
    expect(await screen.findByRole('status')).toHaveTextContent('HMRC Sandbox received');
  });
});
