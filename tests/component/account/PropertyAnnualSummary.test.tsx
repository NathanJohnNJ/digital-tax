// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import PropertyAnnualSummary from '@/app/components/ui/account/taxReturn/PropertyAnnualSummary';

vi.mock('@/client/fraud/clientData', () => ({ buildClientPayload: vi.fn().mockResolvedValue({}) }));
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });
const props = { nino: 'AA123456A', businessId: 'XAIS12345678910', businessType: 'uk-property' as const, taxYear: '2025-26' };

describe('Property annual summary', () => {
  it('prefills the complete retrieved payload without submittedOn and requires confirmation', async () => {
    vi.stubGlobal('fetch', vi.fn()
      .mockResolvedValueOnce(Response.json({ submission: { submittedOn: '2026-01-01T12:00:00Z', ukProperty: { adjustments: { nonResidentLandlord: false, balancingCharge: 2 } } } }))
      .mockResolvedValueOnce(Response.json({ success: true })));
    render(<PropertyAnnualSummary {...props} />);
    const editor = await screen.findByLabelText('Annual submission JSON');
    expect(JSON.parse((editor as HTMLTextAreaElement).value)).toEqual({ ukProperty: { adjustments: { nonResidentLandlord: false, balancingCharge: 2 } } });
    const submit = screen.getByRole('button', { name: 'Save property annual summary' });
    expect(submit).toBeDisabled();
    fireEvent.click(screen.getByRole('checkbox', { name: /I reviewed all figures/ }));
    fireEvent.click(submit);
    await waitFor(() => expect(fetch).toHaveBeenCalledTimes(2));
    const body = JSON.parse(String(vi.mocked(fetch).mock.calls[1][1]?.body));
    expect(body).toMatchObject({ action: 'submit', businessType: 'uk-property', confirm: true, annualSubmission: { ukProperty: { adjustments: { nonResidentLandlord: false, balancingCharge: 2 } } } });
    expect(body.submissionId).toMatch(/^[a-f0-9-]{36}$/);
    expect(await screen.findByText(/HMRC Sandbox accepted/)).toBeInTheDocument();
  });

  it('blocks editing if retrieval fails and validates a new foreign draft', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValueOnce(Response.json({ error: 'Unavailable' }, { status: 503 })));
    const { unmount } = render(<PropertyAnnualSummary {...props} />);
    expect(await screen.findByText('Unavailable')).toBeInTheDocument();
    expect(screen.queryByLabelText('Annual submission JSON')).not.toBeInTheDocument();
    unmount();
    vi.stubGlobal('fetch', vi.fn().mockResolvedValueOnce(Response.json({ submission: null })));
    render(<PropertyAnnualSummary {...props} businessType="foreign-property" />);
    const editor = await screen.findByLabelText('Annual submission JSON');
    fireEvent.click(screen.getByRole('checkbox', { name: /I reviewed all figures/ }));
    fireEvent.click(screen.getByRole('button', { name: 'Save property annual summary' }));
    expect(await screen.findByText(/identity is invalid/)).toBeInTheDocument();
    expect(fetch).toHaveBeenCalledTimes(1);
    fireEvent.change(editor, { target: { value: '{"foreignProperty":[{"countryCode":"FRA"}]}' } });
    expect(screen.getByRole('button', { name: 'Save property annual summary' })).toBeDisabled();
  });

  it('does not choose non-resident status and records an explained uncertain-outcome check', async () => {
    vi.stubGlobal('fetch', vi.fn()
      .mockResolvedValueOnce(Response.json({ submission: null }))
      .mockResolvedValueOnce(Response.json({ submissions: [{ submissionId: '22222222-2222-4222-8222-222222222222', outcome: 'unknown', payload: {} }] }))
      .mockResolvedValueOnce(Response.json({ success: true }))
      .mockResolvedValueOnce(Response.json({ submissions: [{ submissionId: '22222222-2222-4222-8222-222222222222', outcome: 'unknown', payload: {}, reconciliation: { decision: 'not-received', note: 'Checked HMRC' } }] })));
    render(<PropertyAnnualSummary {...props} />);
    const editor = await screen.findByLabelText('Annual submission JSON');
    expect(JSON.parse((editor as HTMLTextAreaElement).value).ukProperty.adjustments.nonResidentLandlord).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Show annual submission history' }));
    const explanation = await screen.findByLabelText('How did you check?');
    expect(screen.getByRole('button', { name: 'Mark not received' })).toBeDisabled();
    fireEvent.change(explanation, { target: { value: 'Checked HMRC' } });
    fireEvent.click(screen.getByRole('checkbox', { name: /I checked the evidence/ }));
    fireEvent.click(screen.getByRole('button', { name: 'Mark not received' }));
    await waitFor(() => expect(fetch).toHaveBeenCalledTimes(4));
    expect(JSON.parse(String(vi.mocked(fetch).mock.calls[2][1]?.body)))
      .toMatchObject({ decision: 'not-received', note: 'Checked HMRC', confirm: true });
    expect(await screen.findByText(/original outcome remains unchanged/)).toBeInTheDocument();
  });

  it.each([
    ['failed', 400, false],
    ['unknown', 503, true],
  ])('uses the right attempt ID after a %s response, without automatically resending', async (outcome, status, sameId) => {
    vi.stubGlobal('fetch', vi.fn()
      .mockResolvedValueOnce(Response.json({ submission: { submittedOn: '2026-01-01T12:00:00Z', ukProperty: { adjustments: { nonResidentLandlord: false } } } }))
      .mockResolvedValueOnce(Response.json({ outcome, error: 'Check the outcome' }, { status }))
      .mockResolvedValueOnce(Response.json({ error: 'Retry stopped' }, { status: 409 })));
    render(<PropertyAnnualSummary {...props} />);
    await screen.findByLabelText('Annual submission JSON');
    fireEvent.click(screen.getByRole('checkbox', { name: /I reviewed all figures/ }));
    fireEvent.click(screen.getByRole('button', { name: 'Save property annual summary' }));
    expect(await screen.findByText(/Check the outcome/)).toBeInTheDocument();
    expect(fetch).toHaveBeenCalledTimes(2);
    fireEvent.click(screen.getByRole('button', { name: 'Save property annual summary' }));
    await screen.findByText(/Retry stopped/);
    const calls = vi.mocked(fetch).mock.calls;
    const first = JSON.parse(String(calls[1][1]?.body)).submissionId;
    const second = JSON.parse(String(calls[2][1]?.body)).submissionId;
    expect(second === first).toBe(sameId);
  });

  it('keeps the same ID after a transport failure', async () => {
    vi.stubGlobal('fetch', vi.fn()
      .mockResolvedValueOnce(Response.json({ submission: { submittedOn: '2026-01-01T12:00:00Z', ukProperty: { adjustments: { nonResidentLandlord: false } } } }))
      .mockRejectedValueOnce(new Error('Network failed'))
      .mockResolvedValueOnce(Response.json({ error: 'Retry stopped' }, { status: 409 })));
    render(<PropertyAnnualSummary {...props} />);
    await screen.findByLabelText('Annual submission JSON');
    fireEvent.click(screen.getByRole('checkbox', { name: /I reviewed all figures/ }));
    fireEvent.click(screen.getByRole('button', { name: 'Save property annual summary' }));
    await screen.findByText(/Network failed/);
    expect(fetch).toHaveBeenCalledTimes(2);
    fireEvent.click(screen.getByRole('button', { name: 'Save property annual summary' }));
    await screen.findByText(/Retry stopped/);
    const calls = vi.mocked(fetch).mock.calls;
    expect(JSON.parse(String(calls[2][1]?.body)).submissionId).toBe(JSON.parse(String(calls[1][1]?.body)).submissionId);
  });
});
