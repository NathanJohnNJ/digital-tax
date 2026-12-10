// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import BusinessSourceSummary from '@/app/components/ui/account/taxReturn/BusinessSourceSummary';

vi.mock('@/client/fraud/clientData', () => ({ buildClientPayload: vi.fn().mockResolvedValue({}) }));
vi.mock('@/app/components/ui/account/taxReturn/BsasAdjustmentForm', () => ({
  default: ({ adjustable }: { adjustable: boolean }) => <p>Adjustment candidate: {String(adjustable)}</p>,
}));
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

describe('foreign BSAS summary review', () => {
  const props = { nino: 'AA123456A', businessId: 'XAIS12345678910', businessType: 'foreign-property' as const, taxYear: '2025-26' };
  const item = { calculationId: '717f3a7a-db8e-11e9-8a34-2a2ae2dbcce4', requestedDateTime: '2026-04-06T00:00:00Z', summaryStatus: 'valid', adjustedSummary: false };

  it('shows the trigger uncertainty and list-before-retry guidance', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValueOnce(Response.json({
      error: 'The summary request outcome is unknown. Check the summary list and independent evidence before triggering again. HMRC: Service unavailable',
      status: 503, outcome: 'unknown', details: { code: 'SERVER_ERROR', message: 'Service unavailable' },
    }, { status: 503 })));
    render(<BusinessSourceSummary {...props} />);
    fireEvent.click(screen.getByRole('button', { name: 'Generate summary' }));
    expect(await screen.findByRole('status')).toHaveTextContent('Check the summary list and independent evidence before triggering again');
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it.each([
    [{ metadata: { summaryStatus: 'valid' }, adjustments: {} }, true],
    [{ metadata: { summaryStatus: 'valid', adjustedDateTime: '2026-04-07T00:00:00Z' }, adjustments: {} }, false],
    [{ metadata: { summaryStatus: 'valid' }, adjustments: { zeroAdjustments: true } }, false],
    [{ metadata: { summaryStatus: 'valid' }, adjustments: {}, adjustedSummaryCalculation: {} }, false],
    [{ metadata: { summaryStatus: 'invalid' }, adjustments: {} }, false],
  ])('shows the correct adjustment candidate for retrieved foreign data', async (result, adjustable) => {
    vi.stubGlobal('fetch', vi.fn()
      .mockResolvedValueOnce(Response.json({ businessSources: [{ summaries: [item] }] }))
      .mockResolvedValueOnce(Response.json({ ...result, summaryFingerprint: 'a'.repeat(64), adjustableSummaryCalculation: {} })));
    render(<BusinessSourceSummary {...props} />);
    fireEvent.click(screen.getByRole('button', { name: 'List summaries' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Review summary' }));
    expect(await screen.findByText(`Adjustment candidate: ${String(adjustable)}`)).toBeInTheDocument();
    if (adjustable) {
      expect(screen.getByText(/empty adjustments object/)).toBeInTheDocument();
      expect(screen.queryByText('Submitted adjustments')).not.toBeInTheDocument();
    }
  });

  describe('UK property original finance-cost explanation', () => {
    const props = { nino: 'AA123456A', businessId: 'XAIS12345678910' };
    const item = { calculationId: '717f3a7a-db8e-11e9-8a34-2a2ae2dbcce4', requestedDateTime: '2026-04-06T00:00:00Z', summaryStatus: 'valid', adjustedSummary: false };

    it.each([
      ['uk-property', '2025-26', true],
      ['uk-property', '2026-27', false],
      ['foreign-property', '2025-26', false],
      ['self-employment', '2025-26', false],
    ] as const)('scopes the original-calculation warning to %s in %s', async (businessType, taxYear, showWarning) => {
      vi.stubGlobal('fetch', vi.fn()
        .mockResolvedValueOnce(Response.json({ businessSources: [{ summaries: [item] }] }))
        .mockResolvedValueOnce(Response.json({
          metadata: { summaryStatus: 'valid' }, summaryFingerprint: 'a'.repeat(64),
          adjustableSummaryCalculation: { totalIncome: 100, totalExpenses: 0, expenses: { residentialFinancialCost: 0 }, taxableProfit: 100 },
        })));
      render(<BusinessSourceSummary {...props} businessType={businessType} taxYear={taxYear} />);
      expect(screen.queryByText(/2025–26 UK residential finance costs/)).not.toBeInTheDocument();
      fireEvent.click(screen.getByRole('button', { name: 'List summaries' }));
      fireEvent.click(await screen.findByRole('button', { name: 'Review summary' }));
      expect(await screen.findByText(/"residentialFinancialCost": 0/)).toBeInTheDocument();
      expect(Boolean(screen.queryByText(/2025–26 UK residential finance costs/))).toBe(showWarning);
      if (showWarning) expect(screen.getByText(/zero does not mean no costs were reported or that relief was granted/)).toBeInTheDocument();
    });
  });
});
