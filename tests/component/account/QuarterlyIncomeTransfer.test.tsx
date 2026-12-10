// @vitest-environment jsdom
import { StrictMode } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import {
  disallowableExpenseFields,
  expenseFields,
  incomeFields,
} from '@/app/components/ui/account/context/CalculatorState';
import { incomeTransferStorageKey } from '@/app/components/ui/account/incomeTransfer';
import QuarterlyUpdates from '@/app/components/ui/account/updates/QuarterlyUpdates';

const { routerReplace } = vi.hoisted(() => ({ routerReplace: vi.fn() }));

vi.mock('next/navigation', () => ({
  useRouter: () => ({ replace: routerReplace }),
}));
vi.mock('@/client/fraud/clientData', () => ({ buildClientPayload: vi.fn().mockResolvedValue({}) }));

function amountValues(fields: readonly { name: string }[], value: string) {
  return Object.fromEntries(fields.map(({ name }) => [name, value]));
}

describe('QuarterlyUpdates income transfer', () => {
  afterEach(() => {
    cleanup();
    window.sessionStorage.clear();
    window.history.replaceState({}, '', '/account/quarterly?incomeTransfer=1');
    vi.clearAllMocks();
    vi.unstubAllGlobals();
  });

  it('opens the itemised form with transferred income, expenses, and disallowable values', async () => {
    window.sessionStorage.setItem(incomeTransferStorageKey, JSON.stringify({
      mode: 'itemised',
      income: { ...amountValues(incomeFields, '0.00'), turnover: '1250.50' },
      consolidatedExpenses: '0.00',
      consolidatedDisallowableExpenses: '0.00',
      expenses: { ...amountValues(expenseFields, '0.00'), costOfGoods: '300.25' },
      disallowableExpenses: { ...amountValues(disallowableExpenseFields, '0.00'), costOfGoodsDisallowable: '45.10' },
    }));
    window.history.replaceState({}, '', '/account/quarterly?nino=AB123456C&businessId=XBIS123&startDate=2025-04-06&endDate=2025-07-05&incomeTransfer=1');

    render(
      <StrictMode>
        <QuarterlyUpdates
          nino="AB123456C"
          businessId="XBIS123"
          startDate="2025-04-06"
          endDate="2025-07-05"
          incomeTransfer
        />
      </StrictMode>,
    );

    await waitFor(() => expect(screen.getByRole('radio', { name: 'Itemised expenses' })).toBeChecked());
    expect(screen.getByLabelText(/Turnover/)).toHaveValue(1250.5);
    expect(document.getElementById('amount-cost-of-goods')).toHaveValue(300.25);
    expect(document.getElementById('amount-cost-of-goods-not-allowable')).toHaveValue(45.1);
    expect(screen.getByText('Disallowable expenses').closest('details')).toHaveProperty('open', true);
    await waitFor(() => expect(routerReplace).toHaveBeenCalledWith(
      '/account/quarterly?nino=AB123456C&businessId=XBIS123&startDate=2025-04-06&endDate=2025-07-05',
    ));
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    expect(window.sessionStorage.getItem(incomeTransferStorageKey)).toBeNull();
  });

  it('prefills the consolidated form when calculators were not used', async () => {
    window.sessionStorage.setItem(incomeTransferStorageKey, JSON.stringify({
      mode: 'consolidated',
      income: { ...amountValues(incomeFields, '0.00'), turnover: '900.00' },
      consolidatedExpenses: '125.50',
      consolidatedDisallowableExpenses: '12.25',
      expenses: amountValues(expenseFields, '0.00'),
      disallowableExpenses: amountValues(disallowableExpenseFields, '0.00'),
    }));

    render(<QuarterlyUpdates incomeTransfer />);

    await waitFor(() => expect(screen.getByRole('radio', { name: 'Consolidated expenses' })).toBeChecked());
    expect(screen.getByLabelText(/Turnover/)).toHaveValue(900);
    expect(screen.getByLabelText(/Total expenses/)).toHaveValue(125.5);
    expect(screen.getByLabelText(/Total disallowable expenses/)).toHaveValue(12.25);
    expect(screen.getByRole('button', { name: 'Illustration only — use reviewed records above' })).toBeDisabled();
  });

  it('calculates consolidated expenses for illustration without submitting replacement totals', async () => {
    const fetchMock = vi.fn().mockResolvedValue({ ok: true, json: async () => ({ success: true }) });
    vi.stubGlobal('fetch', fetchMock);
    render(<QuarterlyUpdates nino="AA123456A" businessId="XAIS12345678910" startDate="2025-04-06" endDate="2025-07-05" />);
    fireEvent.change(screen.getByLabelText(/Total expenses/), { target: { value: '0.30' } });
    fireEvent.change(screen.getByLabelText(/Total disallowable expenses/), { target: { value: '0.20' } });
    fireEvent.click(screen.getByRole('checkbox', { name: /eligible to use consolidated expenses/ }));
    expect(screen.getByText('Illustrative allowable expenses: £0.10')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Illustration only — use reviewed records above' }));
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('blocks submission when the disallowable amount exceeds the gross total', () => {
    render(<QuarterlyUpdates nino="AA123456A" businessId="XAIS12345678910" startDate="2025-04-06" endDate="2025-07-05" />);
    fireEvent.change(screen.getByLabelText(/Total expenses/), { target: { value: '10' } });
    fireEvent.change(screen.getByLabelText(/Total disallowable expenses/), { target: { value: '11' } });
    fireEvent.click(screen.getByRole('checkbox', { name: /eligible to use consolidated expenses/ }));
    expect(screen.getByRole('alert')).toHaveTextContent('cannot exceed total expenses');
    expect(screen.getByRole('button', { name: 'Illustration only — use reviewed records above' })).toBeDisabled();
  });

  it('allows signed expenses in the illustration without submitting them', async () => {
    const fetchMock = vi.fn().mockResolvedValue({ ok: true, json: async () => ({ success: true }) });
    vi.stubGlobal('fetch', fetchMock);
    render(<QuarterlyUpdates nino="AA123456A" businessId="XAIS12345678910" startDate="2025-07-06" endDate="2025-10-05" />);
    fireEvent.change(screen.getByLabelText(/Total expenses/), { target: { value: '-0.30' } });
    fireEvent.change(screen.getByLabelText(/Total disallowable expenses/), { target: { value: '-0.20' } });
    fireEvent.click(screen.getByRole('checkbox', { name: /eligible to use consolidated expenses/ }));
    fireEvent.click(screen.getByRole('button', { name: 'Illustration only — use reviewed records above' }));
    expect(screen.getByText('Illustrative allowable expenses: -£0.10')).toBeInTheDocument();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('reviews server-derived totals without populating the manual submission', async () => {
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({
        fromDate: '2025-04-06', toDate: '2025-10-05',
        totals: [{ recordType: 'expense', category: 'adminCosts', recordCount: '2', amountGbp: '17.25' }],
      }),
    });

    vi.stubGlobal('fetch', fetchMock);
    render(<QuarterlyUpdates nino="AA123456A" businessId="XAIS12345678910" startDate="2025-07-06" endDate="2025-10-05" />);
    fireEvent.click(screen.getByRole('button', { name: 'Review saved record totals' }));
    await waitFor(() => expect(screen.getByText('expense — adminCosts: £17.25 (2 records)')).toBeInTheDocument());
    expect(fetchMock.mock.calls[0][0]).toBe('/api/records/quarterly-preview');
    expect(JSON.parse(fetchMock.mock.calls[0][1].body)).toMatchObject({ businessId: 'XAIS12345678910', fromDate: '2025-04-06', toDate: '2025-10-05', adjustments: [] });
    expect(screen.getByLabelText(/Total expenses/)).toHaveValue(0);
    expect(screen.getByText(/Submission totals come from saved records/)).toBeInTheDocument();
  });

  it('does not subtract tax already taken off trading income from revenue or claim a final taxable profit', () => {
    render(<QuarterlyUpdates nino="AA123456A" businessId="XAIS12345678910" startDate="2025-04-06" endDate="2025-07-05" />);
    fireEvent.change(screen.getByLabelText(/Turnover/), { target: { value: '100' } });
    fireEvent.change(screen.getByLabelText(/Tax taken off trading income/), { target: { value: '20' } });
    const revenue = screen.getByText('Total Revenue');
    expect(revenue.nextElementSibling).toHaveTextContent('£100.00');
    expect(screen.getByText('Profit after entered disallowable expenses').nextElementSibling).toHaveTextContent('£100.00');
    expect(screen.getByText(/not an HMRC tax calculation/)).toBeInTheDocument();
  });

  it('submits only a confirmed reviewed fingerprint, never client-entered totals', async () => {
    const fetchMock = vi.fn()
      .mockResolvedValueOnce({
        ok: true, json: async () => ({
          fromDate: '2025-04-06', toDate: '2025-07-05', fingerprint: 'a'.repeat(64),
          totals: [{ recordType: 'income', category: 'turnover', recordCount: '1', amountGbp: '17.25' }],
        }),
      })
      .mockResolvedValueOnce({ ok: true, json: async () => ({ success: true }) });
    vi.stubGlobal('fetch', fetchMock);
    vi.stubGlobal('crypto', { randomUUID: () => '22222222-2222-4222-8222-222222222222' });
    render(<QuarterlyUpdates nino="AA123456A" businessId="XAIS12345678910" startDate="2025-04-06" endDate="2025-07-05" />);
    fireEvent.click(screen.getByRole('button', { name: 'Review saved record totals' }));
    const submit = await screen.findByRole('button', { name: 'Submit reviewed records to HMRC Sandbox' });
    expect(submit).toBeDisabled();
    fireEvent.click(screen.getByRole('checkbox', { name: /I reviewed these records/ }));
    fireEvent.click(submit);
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(2));
    const [url, options] = fetchMock.mock.calls[1];
    expect(url).toBe('/api/records/quarterly-submit');
    const body = JSON.parse(options.body);
    expect(body).toMatchObject({
      submissionId: '22222222-2222-4222-8222-222222222222', fingerprint: 'a'.repeat(64),
      fromDate: '2025-04-06', toDate: '2025-07-05', taxYear: '2025-26',
    });
    expect(body).not.toHaveProperty('periodIncome');
    expect(body).not.toHaveProperty('periodExpenses');
    await waitFor(() => expect(screen.getByRole('status')).toHaveTextContent('HMRC Sandbox received'));
  });

  it('reviews explicit adjustments and a calendar start before submitting the same reviewed evidence', async () => {
    const adjustment = { section: 'expense', category: 'adminCosts', amount: '-5', explanation: 'Private share' };
    const fetchMock = vi.fn()
      .mockResolvedValueOnce({ ok: true, json: async () => ({
        fromDate: '2025-04-01', toDate: '2025-06-30', fingerprint: 'a'.repeat(64),
        adjustments: [adjustment], totals: [], cumulativePayload: { periodExpenses: { adminCosts: 25 } },
      }) })
      .mockResolvedValueOnce({ ok: true, json: async () => ({ success: true }) });
    vi.stubGlobal('fetch', fetchMock);
    vi.stubGlobal('crypto', { randomUUID: () => '22222222-2222-4222-8222-222222222222' });
    render(<QuarterlyUpdates nino="AA123456A" businessId="XAIS12345678910" startDate="2025-04-01" endDate="2025-06-30" selectedTaxYear="2025-26" />);
    fireEvent.change(screen.getByLabelText('Reporting start date'), { target: { value: '2025-04-01' } });
    fireEvent.click(screen.getByRole('button', { name: 'Add category adjustment' }));
    fireEvent.change(screen.getByLabelText('Adjustment category'), { target: { value: 'adminCosts' } });
    fireEvent.change(screen.getByLabelText('Change in pounds'), { target: { value: '-5' } });
    fireEvent.change(screen.getByLabelText('Adjustment explanation'), { target: { value: 'Private share' } });
    fireEvent.click(screen.getByRole('button', { name: 'Review saved record totals' }));
    const submit = await screen.findByRole('button', { name: 'Submit reviewed records to HMRC Sandbox' });
    expect(JSON.parse(fetchMock.mock.calls[0][1].body)).toMatchObject({ fromDate: '2025-04-01', adjustments: [adjustment] });
    fireEvent.click(screen.getByRole('checkbox', { name: /I reviewed these records/ }));
    fireEvent.click(submit);
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(2));
    expect(JSON.parse(fetchMock.mock.calls[1][1].body)).toMatchObject({ fromDate: '2025-04-01', adjustments: [adjustment], confirm: true });
  });

  it('requires an explicit HMRC check and explanation to reconcile an uncertain submission', async () => {
    const submissionId = '22222222-2222-4222-8222-222222222222';
    const item = { submissionId, fromDate: '2025-04-06', toDate: '2025-07-05', outcome: 'unknown', reconciliation: null, payload: {} };
    const fetchMock = vi.fn()
      .mockResolvedValueOnce({ ok: true, json: async () => ({ submissions: [item] }) })
      .mockResolvedValueOnce({ ok: true, json: async () => ({ success: true }) })
      .mockResolvedValueOnce({ ok: true, json: async () => ({ submissions: [{ ...item, reconciliation: { decision: 'received', note: 'Checked HMRC' } }] }) });
    vi.stubGlobal('fetch', fetchMock);
    render(<QuarterlyUpdates nino="AA123456A" businessId="XAIS12345678910" startDate="2025-04-06" endDate="2025-07-05" />);
    fireEvent.click(screen.getByRole('button', { name: 'Review record submission history' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Record HMRC check' }));
    const save = screen.getByRole('button', { name: 'Save HMRC check' });
    expect(save).toBeDisabled();
    fireEvent.click(screen.getByRole('radio', { name: /I checked HMRC and the update was received/ }));
    fireEvent.change(screen.getByLabelText('How did you check?'), { target: { value: 'Checked HMRC' } });
    fireEvent.click(save);
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(3));
    const body = JSON.parse(fetchMock.mock.calls[1][1].body);
    expect(body).toEqual({ submissionId, decision: 'received', note: 'Checked HMRC', confirm: true });
    expect(await screen.findByText(/HMRC check recorded: received/)).toBeInTheDocument();
  });

  it('retrieves stateful HMRC updates for comparison with the selected business and year', async () => {
    const fetchMock = vi.fn().mockResolvedValue({ ok: true, json: async () => ({ updates: [{ periodIncome: { turnover: 75 } }] }) });
    vi.stubGlobal('fetch', fetchMock);
    render(<QuarterlyUpdates nino="AA123456A" businessId="XAIS12345678910" startDate="2025-04-06" endDate="2025-07-05" selectedTaxYear="2025-26" />);
    fireEvent.click(screen.getByRole('button', { name: 'Retrieve HMRC updates' }));
    await waitFor(() => expect(fetchMock).toHaveBeenCalledOnce());
    expect(fetchMock.mock.calls[0][0]).toBe('/api/hmrc/userRestrictedAuth/quarterlyUpdateHistory');
    expect(JSON.parse(fetchMock.mock.calls[0][1].body)).toMatchObject({ businessId: 'XAIS12345678910', taxYear: '2025-26' });
    expect(await screen.findByText(/"turnover": 75/)).toBeInTheDocument();
    expect(screen.getByText(/matching summary alone may not prove/)).toBeInTheDocument();
  });
  it('clears a reviewed payload when the selected NINO changes', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue({
      ok: true, json: async () => ({ fromDate: '2025-04-06', toDate: '2025-07-05', totals: [], fingerprint: 'a'.repeat(64), cumulativePayload: {} }),
    }));
    const { rerender } = render(<QuarterlyUpdates nino="AA123456A" businessId="XAIS12345678910" startDate="2025-04-06" endDate="2025-07-05" />);
    fireEvent.click(screen.getByRole('button', { name: 'Review saved record totals' }));
    expect(await screen.findByRole('button', { name: 'Submit reviewed records to HMRC Sandbox' })).toBeInTheDocument();
    rerender(<QuarterlyUpdates nino="BB123456B" businessId="XAIS12345678910" startDate="2025-04-06" endDate="2025-07-05" />);
    expect(screen.queryByRole('button', { name: 'Submit reviewed records to HMRC Sandbox' })).not.toBeInTheDocument();
  });
});
