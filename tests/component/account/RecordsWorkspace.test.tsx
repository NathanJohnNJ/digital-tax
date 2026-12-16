// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import RecordsWorkspace from '@/app/components/ui/account/RecordsWorkspace';

const businessId = '11111111-1111-4111-8111-111111111111';

function jsonResponse(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
}

describe('digital records workspace', () => {
  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
  });

  it('creates a record for the selected verified business and refreshes the list', async () => {
    const savedRecord = {
      id: '22222222-2222-4222-8222-222222222222',
      recordBusinessId: businessId,
      recordDate: '2026-04-08',
      recordType: 'income',
      category: 'turnover',
      description: '',
      sourceAmount: '125.50',
      sourceCurrency: 'GBP',
      amountGbp: '125.50',
      exchangeRate: null,
      exchangeRateDate: null,
      exchangeRateSource: null,
      foreignPropertyId: null,
      foreignPropertyCountryCode: null,
      version: 1,
      archivedAt: null,
    };
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(jsonResponse({ businesses: [{
        recordBusinessId: businessId,
        hmrcBusinessId: 'XBIS12345678901',
        typeOfBusiness: 'self-employment',
        tradingName: 'Design',
        isActive: true,
      }] }))
      .mockResolvedValueOnce(jsonResponse({ records: [], nextOffset: null }))
      .mockResolvedValueOnce(jsonResponse({ record: savedRecord }, 201))
      .mockResolvedValueOnce(jsonResponse({ records: [], nextOffset: null }));
    vi.stubGlobal('fetch', fetchMock);
    render(<RecordsWorkspace />);

    await screen.findByText('No records match these filters.');
    expect(screen.getByRole('link', { name: 'Account closure or data request' }))
      .toHaveAttribute('href', 'mailto:dt@njtd.xyz?subject=Digital%20Tax%20-%20Account%20closure%20or%20data%20request');
    fireEvent.change(screen.getByLabelText('Record date'), { target: { value: '2026-04-08' } });
    fireEvent.change(screen.getByLabelText('Original amount'), { target: { value: '125.50' } });
    fireEvent.change(screen.getByLabelText('Amount in GBP'), { target: { value: '125.50' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save record' }));

    expect(await screen.findByRole('status')).toHaveTextContent('Record saved.');
    const [url, options] = fetchMock.mock.calls[2];
    expect(url).toBe('/api/records');
    expect(JSON.parse(String(options.body))).toMatchObject({
      recordBusinessId: businessId,
      recordDate: '2026-04-08',
      category: 'turnover',
      sourceAmount: '125.50',
      amountGbp: '125.50',
    });
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(4));
  });
});
