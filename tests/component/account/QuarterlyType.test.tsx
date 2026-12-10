// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import QuarterlyType from '@/app/components/ui/account/obligations/QuarterlyType';

vi.mock('@/client/fraud/clientData', () => ({ buildClientPayload: vi.fn().mockResolvedValue({}) }));
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });
describe('Quarterly period choice', () => {
  it('requires an explained confirmation and sends the selected election', async () => {
    vi.stubGlobal('crypto', { randomUUID: () => '22222222-2222-4222-8222-222222222222' });
    vi.stubGlobal('fetch', vi.fn()
      .mockResolvedValueOnce(Response.json({ quarterlyTypeChoice: null }))
      .mockResolvedValueOnce(Response.json({ success: true }))
      .mockResolvedValueOnce(Response.json({ submissions: [] })));
    render(<QuarterlyType nino="AA123456A" businessId="XAIS12345678910" taxYear="2025-26" />);
    fireEvent.click(screen.getByRole('button', { name: 'Retrieve latest HMRC choice' }));
    expect(await screen.findByText(/HMRC did not return a choice/)).toBeInTheDocument();
    const update = screen.getByRole('button', { name: 'Update period choice' });
    expect(update).toBeDisabled();
    fireEvent.change(screen.getByLabelText('Quarterly period type'), { target: { value: 'calendar' } });
    fireEvent.change(screen.getByLabelText('Reason for choice or reconciliation'), { target: { value: '31 March accounts' } });
    fireEvent.click(screen.getByRole('checkbox', { name: /I confirm/ }));
    fireEvent.click(update);
    await waitFor(() => expect(fetch).toHaveBeenCalledTimes(3));
    expect(JSON.parse(String(vi.mocked(fetch).mock.calls[1][1]?.body))).toMatchObject({
      action: 'update', quarterlyType: 'calendar', confirm: true, note: '31 March accounts',
    });
  });
});
