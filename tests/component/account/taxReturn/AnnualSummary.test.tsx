// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import AnnualSummary from '@/app/components/ui/account/taxReturn/AnnualSummary';

vi.mock('@/client/fraud/clientData', () => ({
  buildClientPayload: vi.fn().mockResolvedValue({ connectionMethod: 'WEB_APP_VIA_SERVER' }),
}));

function apiResponse(body: unknown) {
  return {
    ok: true,
    json: async () => body,
  };
}

describe('AnnualSummary', () => {
  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
  });

  it.each([
    {
      endDate: '2024-04-05',
      visible: ['Overlap relief used', 'Zero-emissions goods vehicle allowance', 'Electric charge-point allowance'],
      hidden: ['Transition profit amount', 'Adjustment to profits for Class 4 National Insurance', 'First-year allowance on plant and machinery'],
      businessDetailsChangedRecently: true,
    },
    {
      endDate: '2025-04-05',
      visible: ['Transition profit amount', 'Zero-emissions goods vehicle allowance', 'Electric charge-point allowance'],
      hidden: ['Overlap relief used', 'Adjustment to profits for Class 4 National Insurance', 'First-year allowance on plant and machinery'],
      businessDetailsChangedRecently: true,
    },
    {
      endDate: '2026-04-05',
      visible: ['Transition profit amount'],
      hidden: ['Overlap relief used', 'Zero-emissions goods vehicle allowance', 'Electric charge-point allowance', 'Adjustment to profits for Class 4 National Insurance', 'First-year allowance on plant and machinery'],
      businessDetailsChangedRecently: true,
    },
    {
      endDate: '2027-04-05',
      visible: ['Transition profit amount', 'Adjustment to profits for Class 4 National Insurance', 'First-year allowance on plant and machinery'],
      hidden: ['Overlap relief used', 'Zero-emissions goods vehicle allowance', 'Electric charge-point allowance'],
      businessDetailsChangedRecently: false,
    },
  ])('shows only fields supported by the annual schema for tax year ending $endDate', async ({
    endDate,
    visible,
    hidden,
    businessDetailsChangedRecently,
  }) => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(apiResponse({ submission: null })));
    render(
      <AnnualSummary
        nino="AB123456C"
        businessId="XAIS12345678910"
        startDate={`${Number(endDate.slice(0, 4)) - 1}-04-06`}
        endDate={endDate}
      />,
    );

    await screen.findByRole('button', { name: 'Save annual summary with HMRC' });
    for (const label of visible) expect(screen.getByLabelText(new RegExp(label))).toBeInTheDocument();
    for (const label of hidden) expect(screen.queryByLabelText(new RegExp(label))).not.toBeInTheDocument();
    expect(screen.queryByLabelText('Business details changed recently') !== null).toBe(businessDetailsChangedRecently);
  });

  it('submits the 2026-27 schema fields and structured building allowance shape', async () => {
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(apiResponse({ submission: null }))
      .mockResolvedValueOnce(apiResponse({ success: true }));
    vi.stubGlobal('fetch', fetchMock);

    render(
      <AnnualSummary
        nino="AB123456C"
        businessId="XAIS12345678910"
        startDate="2026-04-06"
        endDate="2027-04-05"
      />,
    );
    await screen.findByRole('button', { name: 'Save annual summary with HMRC' });

    fireEvent.change(screen.getByLabelText(/Transition profit amount/), { target: { value: '1200.50' } });
    fireEvent.change(screen.getByLabelText(/Transition profit acceleration amount/), { target: { value: '100' } });
    fireEvent.change(screen.getByLabelText(/Adjustment to profits for Class 4 National Insurance/), { target: { value: '250' } });
    fireEvent.change(screen.getByLabelText(/First-year allowance on plant and machinery/), { target: { value: '400' } });
    fireEvent.change(screen.getByLabelText('Class 4 National Insurance exemption reason'), { target: { value: 'trustee' } });
    fireEvent.click(screen.getByRole('button', { name: 'Add structured building allowance' }));

    const amountInputs = screen.getAllByLabelText('Allowance amount (£)');
    fireEvent.change(amountInputs[0], { target: { value: '75.25' } });
    fireEvent.change(screen.getByLabelText('Building postcode (required)'), { target: { value: 'SW1A 2AA' } });
    fireEvent.change(screen.getByLabelText('Building name'), { target: { value: 'Example House' } });

    fireEvent.click(screen.getByLabelText(/I have reviewed these annual figures/));
    fireEvent.click(screen.getByRole('button', { name: 'Save annual summary with HMRC' }));
    await waitFor(() => expect(fetchMock.mock.calls.length).toBeGreaterThanOrEqual(2));

    const submissionRequest = JSON.parse(String(fetchMock.mock.calls[1][1]?.body));
    const submission = submissionRequest.annualSubmission;
    expect(submissionRequest.confirm).toBe(true);
    expect(submissionRequest.submissionId).toMatch(/^[a-f0-9-]{36}$/);
    expect(submission.adjustments).toEqual({
      transitionProfitAmount: 1200.5,
      transitionProfitAccelerationAmount: 100,
      adjustmentToProfitsForClass4: 250,
    });
    expect(submission.allowances).toEqual({
      firstYearAllowanceOnPlantAndMachinery: 400,
      structuredBuildingAllowance: [{
        amount: 75.25,
        building: { name: 'Example House', postcode: 'SW1A 2AA' },
      }],
    });
    expect(submission.nonFinancials).toEqual({ class4NicsExemptionReason: 'trustee' });
    expect(submission.adjustments.overlapReliefUsed).toBeUndefined();
    expect(submission.allowances.zeroEmissionsGoodsVehicleAllowance).toBeUndefined();
    expect(submission.allowances.electricChargePointAllowance).toBeUndefined();
    expect(submission.nonFinancials.businessDetailsChangedRecently).toBeUndefined();
  });

  it('lets the user review and reconcile an uncertain annual attempt', async () => {
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(apiResponse({ submission: null }))
      .mockResolvedValueOnce({ ok: false, json: async () => ({ error: 'Outcome unknown' }) })
      .mockResolvedValueOnce(apiResponse({ submissions: [{
        submissionId: '22222222-2222-4222-8222-222222222222', outcome: 'unknown', createdAt: '2026-12-05', payload: { adjustments: { basisAdjustment: 10 } },
      }] }))
      .mockResolvedValueOnce(apiResponse({ success: true }))
      .mockResolvedValueOnce(apiResponse({ submissions: [] }));
    vi.stubGlobal('fetch', fetchMock);
    render(<AnnualSummary nino="AB123456C" businessId="XAIS12345678910" startDate="2025-04-06" endDate="2026-04-05" />);
    await screen.findByRole('button', { name: 'Save annual summary with HMRC' });
    fireEvent.change(screen.getByLabelText(/Basis period adjustment/), { target: { value: '10' } });
    fireEvent.click(screen.getByLabelText(/I have reviewed these annual figures/));
    fireEvent.click(screen.getByRole('button', { name: 'Save annual summary with HMRC' }));
    expect(await screen.findByText(/2026-12-05 — unknown/)).toBeInTheDocument();
    expect(screen.getByText(/Matching figures alone do not prove/)).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText(/How did you check/), { target: { value: 'Checked independent evidence' } });
    fireEvent.click(screen.getByLabelText(/I checked the evidence/));
    fireEvent.click(screen.getByRole('button', { name: 'Mark not received' }));
    await waitFor(() => expect(fetchMock.mock.calls.some(([, options]) => options?.method === 'PATCH')).toBe(true));
    const call = fetchMock.mock.calls.find(([, options]) => options?.method === 'PATCH');
    expect(JSON.parse(String(call?.[1]?.body))).toMatchObject({ decision: 'not-received', confirm: true, note: 'Checked independent evidence' });
  });

  it('prevents replacing HMRC figures when retrieval fails or contains unsupported data', async () => {
    const fetchMock = vi.fn()
      .mockResolvedValueOnce({ ok: false, json: async () => ({ error: 'HMRC unavailable' }) })
      .mockResolvedValueOnce(apiResponse({ submission: { adjustments: { newUnknownField: 10 } } }))
      .mockResolvedValueOnce(apiResponse({ submission: null }));
    vi.stubGlobal('fetch', fetchMock);
    render(<AnnualSummary nino="AB123456C" businessId="XAIS12345678910" startDate="2025-04-06" endDate="2026-04-05" />);
    expect(await screen.findByText(/HMRC unavailable/)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Save annual summary with HMRC' })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Retry retrieval' }));
    expect(await screen.findByText(/contains figures this form cannot safely reproduce/)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Save annual summary with HMRC' })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Retry retrieval' }));
    expect(await screen.findByRole('button', { name: 'Save annual summary with HMRC' })).toBeDisabled();
  });

  it('shows annual reconciliation evidence from the server when requested', async () => {
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(apiResponse({ submission: null }))
      .mockResolvedValueOnce(apiResponse({
        reconciliation: {
          available: true,
          hmrcVsSnapshotDeltas: [{ path: 'periodIncome.turnover', left: 100, right: 120, delta: 20 }],
        },
      }));
    vi.stubGlobal('fetch', fetchMock);
    render(<AnnualSummary nino="AB123456C" businessId="XAIS12345678910" startDate="2025-04-06" endDate="2026-04-05" />);
    await screen.findByRole('button', { name: 'Save annual summary with HMRC' });
    fireEvent.click(screen.getByRole('button', { name: 'Reconcile annual figures' }));
    expect(await screen.findByText('Annual reconciliation — quarterly and saved records')).toBeInTheDocument();
    expect(await screen.findByText(/evidence comparison only/i)).toBeInTheDocument();
    const reconcileRequest = JSON.parse(String(fetchMock.mock.calls[1][1]?.body));
    expect(reconcileRequest).toMatchObject({ action: 'reconcile', businessId: 'XAIS12345678910', taxYear: '2025-26' });
  });

  it('reuses the same attempt reference when retrying after a lost response', async () => {
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(apiResponse({ submission: null }))
      .mockRejectedValueOnce(new Error('Network failed'))
      .mockResolvedValueOnce(apiResponse({ submissions: [] }))
      .mockResolvedValueOnce(apiResponse({ success: true, previouslySubmitted: true }))
      .mockResolvedValueOnce(apiResponse({ submissions: [] }));
    vi.stubGlobal('fetch', fetchMock);
    render(<AnnualSummary nino="AB123456C" businessId="XAIS12345678910" startDate="2025-04-06" endDate="2026-04-05" />);
    await screen.findByRole('button', { name: 'Save annual summary with HMRC' });
    fireEvent.change(screen.getByLabelText(/Basis period adjustment/), { target: { value: '10' } });
    fireEvent.click(screen.getByLabelText(/I have reviewed these annual figures/));
    fireEvent.click(screen.getByRole('button', { name: 'Save annual summary with HMRC' }));
    expect(await screen.findByText('Network failed')).toBeInTheDocument();
    await waitFor(() => expect(screen.getByRole('button', { name: 'Save annual summary with HMRC' })).toBeEnabled());
    fireEvent.click(screen.getByRole('button', { name: 'Save annual summary with HMRC' }));
    await screen.findByText(/previously accepted/);
    const submits = fetchMock.mock.calls.filter(([, options]) => options?.method === 'POST'
      && JSON.parse(String(options.body)).action === 'submit');
    expect(submits).toHaveLength(2);
    expect(JSON.parse(String(submits[0][1].body)).submissionId).toBe(JSON.parse(String(submits[1][1].body)).submissionId);
  });
});
