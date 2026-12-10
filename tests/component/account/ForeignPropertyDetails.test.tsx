// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import ForeignPropertyDetails from '@/app/components/ui/account/ForeignPropertyDetails';

vi.mock('@/client/fraud/clientData', () => ({ buildClientPayload: vi.fn().mockResolvedValue({}) }));
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });
const id = '8e8b8450-dc1b-4360-8109-7067337b42cb';
const attempt = { attemptId: id, taxYear: '2026-27', payload: { propertyName: 'Fixture house', countryCode: 'FRA' },
  outcome: 'unknown', propertyId: null, reconciliationDecision: null, reconciliationNote: null };
function mount() { return render(<ForeignPropertyDetails nino="AA123456A" businessId="XAIS12345678910" />); }
function form() {
  fireEvent.change(screen.getByLabelText('Tax year'), { target: { value: '2026-27' } });
  fireEvent.change(screen.getByLabelText('Property name'), { target: { value: 'Fixture house' } });
  fireEvent.change(screen.getByLabelText('Country code (ISO alpha-3)'), { target: { value: 'FRA' } });
}

describe('foreign property creation recovery', () => {
  it('restores a cross-year unresolved guard from server history and requires a list, explanation and confirmation', async () => {
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(Response.json({ attempts: [attempt] }))
      .mockResolvedValueOnce(Response.json({ details: { code: 'MATCHING_RESOURCE_NOT_FOUND' } }, { status: 404 }))
      .mockResolvedValueOnce(Response.json({ reconciled: true }))
      .mockResolvedValueOnce(Response.json({ attempts: [{ ...attempt, reconciliationDecision: 'not-received', reconciliationNote: 'Checked independent evidence' }] }));
    vi.stubGlobal('fetch', fetchMock);
    mount();
    form();
    expect(await screen.findByText(/unresolved 2026-27 creation blocks all years/)).toBeInTheDocument();
    const create = screen.getByRole('button', { name: 'Create property in HMRC Sandbox' });
    expect(create).toBeDisabled();
    const check = screen.getByRole('checkbox', { name: /I checked the HMRC list/ });
    expect(check).toBeDisabled();
    fireEvent.click(screen.getByRole('button', { name: 'Retrieve properties' }));
    expect(await screen.findByText('No properties found for this year.')).toBeInTheDocument();
    fireEvent.click(check);
    const decision = screen.getByRole('button', { name: 'Record as not received' });
    expect(decision).toBeDisabled();
    fireEvent.change(screen.getByLabelText('Explain the evidence checked'), { target: { value: 'Checked independent evidence' } });
    fireEvent.click(decision);
    expect(await screen.findByText(/Your decision was recorded as an assertion/)).toBeInTheDocument();
    await waitFor(() => expect(create).toBeEnabled());
    expect(JSON.parse(String(fetchMock.mock.calls[2][1].body))).toMatchObject({ attemptId: id, decision: 'not-received', confirmed: true });
    expect(screen.getByText(/your assertion: not-received/)).toBeInTheDocument();
  });

  it('fails closed if history is unavailable', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(Response.json({ error: 'unavailable' }, { status: 500 })));
    mount(); form();
    expect(await screen.findByRole('alert')).toHaveTextContent('Creating is disabled');
    expect(screen.getByRole('button', { name: 'Create property in HMRC Sandbox' })).toBeDisabled();
  });

  it('refreshes history after a lost response and displays the saved property ID', async () => {
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(Response.json({ attempts: [] }))
      .mockRejectedValueOnce(new Error('Network failed'))
      .mockResolvedValueOnce(Response.json({ attempts: [{ ...attempt, outcome: 'succeeded', propertyId: id }] }));
    vi.stubGlobal('fetch', fetchMock);
    mount(); form();
    const create = screen.getByRole('button', { name: 'Create property in HMRC Sandbox' });
    await waitFor(() => expect(create).toBeEnabled());
    fireEvent.click(create);
    expect(await screen.findByText(/creation outcome is unknown/)).toBeInTheDocument();
    expect(await screen.findByText(new RegExp(`property ID ${id}`))).toBeInTheDocument();
    expect(fetchMock).toHaveBeenCalledTimes(3);
    expect(JSON.parse(String(fetchMock.mock.calls[1][1].body))).toMatchObject({ action: 'create', attemptId: expect.any(String) });
  });

  it('does not present a duplicate-name rejection as an uncertain attempt', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValueOnce(Response.json({ attempts: [] }))
      .mockResolvedValueOnce(Response.json({ details: { code: 'RULE_DUPLICATE_PROPERTY_NAME' } }, { status: 400 }))
      .mockResolvedValueOnce(Response.json({ attempts: [] })));
    mount(); form();
    const create = screen.getByRole('button', { name: 'Create property in HMRC Sandbox' });
    await waitFor(() => expect(create).toBeEnabled());
    fireEvent.click(create);
    expect(await screen.findByText(/property with this name and country already exists/)).toBeInTheDocument();
    expect(screen.queryByRole('checkbox', { name: /I checked the HMRC list/ })).not.toBeInTheDocument();
  });
});
