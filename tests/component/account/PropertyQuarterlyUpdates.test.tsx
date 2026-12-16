// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import PropertyQuarterlyUpdates from '@/app/components/ui/account/updates/PropertyQuarterlyUpdates';

vi.mock('@/client/fraud/clientData', () => ({ buildClientPayload: vi.fn().mockResolvedValue({}) }));

afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

describe('Property quarterly update', () => {
  it('reuses the reviewed submission reference when retrying the same property update', async () => {
    vi.stubGlobal('crypto', { randomUUID: () => '33333333-3333-4333-8333-333333333333' });
    vi.stubGlobal('fetch', vi.fn()
      .mockResolvedValueOnce(Response.json({ records: [], fingerprint: 'b'.repeat(64), cumulativePayload: {} }))
      .mockResolvedValueOnce(Response.json({ error: 'Transport outcome unknown', submissionId: '33333333-3333-4333-8333-333333333333' }, { status: 502 }))
      .mockResolvedValueOnce(Response.json({ success: true, submissionId: '33333333-3333-4333-8333-333333333333' })));
    render(<PropertyQuarterlyUpdates nino="AA123456A" businessId="XAIS12345678910" businessType="uk-property" startDate="2025-04-06" endDate="2025-07-05" />);
    fireEvent.click(screen.getByRole('button', { name: 'Review saved records' }));
    expect(await screen.findByText('Exact proposed HMRC payload')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('checkbox', { name: /I reviewed the records/ }));
    fireEvent.click(screen.getByRole('button', { name: 'Submit reviewed update' }));
    await waitFor(() => expect(fetch).toHaveBeenCalledTimes(2));
    const failedBody = JSON.parse(String(vi.mocked(fetch).mock.calls[1][1]?.body));
    fireEvent.click(screen.getByRole('button', { name: 'Submit reviewed update' }));
    await waitFor(() => expect(fetch).toHaveBeenCalledTimes(3));
    const retryBody = JSON.parse(String(vi.mocked(fetch).mock.calls[2][1]?.body));
    expect(retryBody.submissionId).toBe(failedBody.submissionId);
  });
  it('reviews explicit supplemental evidence and submits the reviewed payload reference', async () => {
    vi.stubGlobal('fetch', vi.fn()
      .mockResolvedValueOnce(Response.json({ records: [], fingerprint: 'a'.repeat(64), cumulativePayload: { fromDate: '2025-04-06', toDate: '2025-07-05', ukProperty: { expenses: { residentialFinancialCostsCarriedForward: 12.34 } } } }))
      .mockResolvedValueOnce(Response.json({ success: true })));
    render(<PropertyQuarterlyUpdates nino="AA123456A" businessId="XAIS12345678910" businessType="uk-property" startDate="2025-04-06" endDate="2025-07-05" />);
    fireEvent.click(screen.getByRole('button', { name: 'Add supplementary values' }));
    fireEvent.change(screen.getByLabelText('Unused residential finance costs brought into this tax year'), { target: { value: '12.34' } });
    fireEvent.change(screen.getByLabelText('Explanation'), { target: { value: 'Prior-year return' } });
    fireEvent.click(screen.getByRole('button', { name: 'Review saved records' }));
    expect(await screen.findByText('Exact proposed HMRC payload')).toBeInTheDocument();
    const preview = JSON.parse(String(vi.mocked(fetch).mock.calls[0][1]?.body));
    expect(preview.extras).toEqual([{ group: 'uk', note: 'Prior-year return', broughtForward: '12.34' }]);
    fireEvent.click(screen.getByRole('checkbox', { name: /I reviewed the records/ }));
    fireEvent.click(screen.getByRole('button', { name: 'Submit reviewed update' }));
    await waitFor(() => expect(fetch).toHaveBeenCalledTimes(2));
    const submission = JSON.parse(String(vi.mocked(fetch).mock.calls[1][1]?.body));
    expect(submission).toMatchObject({ businessType: 'uk-property', extras: preview.extras, fingerprint: 'a'.repeat(64), confirm: true });
    expect(await screen.findByRole('status')).toHaveTextContent('HMRC Sandbox received');
  });
  it('invalidates a review when supplementary values are edited', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(Response.json({ records: [], fingerprint: 'a'.repeat(64), cumulativePayload: {} })));
    render(<PropertyQuarterlyUpdates nino="AA123456A" businessId="XAIS12345678910" businessType="uk-property" startDate="2025-04-06" endDate="2025-07-05" />);
    fireEvent.click(screen.getByRole('button', { name: 'Add supplementary values' }));
    fireEvent.change(screen.getByLabelText('Tax deducted'), { target: { value: '1' } });
    fireEvent.change(screen.getByLabelText('Explanation'), { target: { value: 'Evidence' } });
    fireEvent.click(screen.getByRole('button', { name: 'Review saved records' }));
    expect(await screen.findByText('Exact proposed HMRC payload')).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText('Tax deducted'), { target: { value: '2' } });
    expect(screen.queryByText('Exact proposed HMRC payload')).not.toBeInTheDocument();
  });
  it('discards an in-flight review if the reporting start changes', async () => {
    let resolve!: (response: Response) => void;
    vi.stubGlobal('fetch', vi.fn(() => new Promise<Response>((done) => { resolve = done; })));
    render(<PropertyQuarterlyUpdates nino="AA123456A" businessId="XAIS12345678910" businessType="uk-property" startDate="2025-04-06" endDate="2025-12-31" selectedTaxYear="2025-26" />);
    fireEvent.click(screen.getByRole('button', { name: 'Review saved records' }));
    await waitFor(() => expect(fetch).toHaveBeenCalledOnce());
    fireEvent.change(screen.getByLabelText(/Reporting start date/), { target: { value: '2025-04-01' } });
    await act(async () => { resolve(Response.json({ records: [], fingerprint: 'a'.repeat(64), cumulativePayload: {} })); });
    expect(screen.queryByText('Exact proposed HMRC payload')).not.toBeInTheDocument();
  });
  it('previews and submits the reviewed non-standard start', async () => {
    vi.stubGlobal('fetch', vi.fn()
      .mockResolvedValueOnce(Response.json({ records: [], fingerprint: 'a'.repeat(64), cumulativePayload: {} }))
      .mockResolvedValueOnce(Response.json({ success: true })));
    render(<PropertyQuarterlyUpdates nino="AA123456A" businessId="XAIS12345678910" businessType="uk-property" startDate="2025-04-06" endDate="2025-12-31" selectedTaxYear="2025-26" />);
    fireEvent.change(screen.getByLabelText(/Reporting start date/), { target: { value: '2025-08-15' } });
    fireEvent.click(screen.getByRole('button', { name: 'Review saved records' }));
    expect(await screen.findByText('Exact proposed HMRC payload')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('checkbox', { name: /I reviewed the records/ }));
    fireEvent.click(screen.getByRole('button', { name: 'Submit reviewed update' }));
    await waitFor(() => expect(fetch).toHaveBeenCalledTimes(2));
    for (const call of vi.mocked(fetch).mock.calls) {
      expect(JSON.parse(String(call[1]?.body))).toMatchObject({ taxYear: '2025-26', fromDate: '2025-08-15', toDate: '2025-12-31' });
    }
  });
});
