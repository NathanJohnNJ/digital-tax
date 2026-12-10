'use client';

import { useState } from 'react';
import { buildClientPayload } from '@/client/fraud/clientData';
import BsasAdjustmentForm from './BsasAdjustmentForm';
import { hasEmptyForeignAdjustments, isBsasAdjustmentCandidate } from '@/lib/bsasSummaryState';

type BusinessType = 'self-employment' | 'uk-property' | 'foreign-property';
type Summary = { calculationId: string; requestedDateTime: string; summaryStatus: string; adjustedSummary: boolean };
type Result = {
  metadata: { summaryStatus: string; adjustedDateTime?: string };
  summaryFingerprint: string;
  adjustableSummaryCalculation: Record<string, unknown>;
  adjustedSummaryCalculation?: Record<string, unknown>;
  adjustments?: Record<string, unknown>;
};

export default function BusinessSourceSummary({ nino, businessId, businessType, taxYear }: {
  nino: string; businessId: string; businessType: BusinessType; taxYear: string;
}) {
  const [summaries, setSummaries] = useState<Summary[]>();
  const [summary, setSummary] = useState<Result>();
  const [summaryId, setSummaryId] = useState('');
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');

  async function request(action: 'trigger' | 'list' | 'retrieve', calculationId?: string) {
    const clientData = await buildClientPayload();
    const response = await fetch('/api/hmrc/userRestrictedAuth/businessSourceSummary', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ action, nino, businessId, businessType, taxYear, clientData, ...(calculationId && { calculationId }) }),
    });
    const result = await response.json();
    if (!response.ok) throw new Error(typeof result.error === 'string' ? result.error : 'HMRC could not complete the request.');
    return result;
  }

  async function list() {
    setBusy(true);
    setMessage('');
    try {
      const result = await request('list');
      setSummaries(result.businessSources.flatMap((source: { summaries: Summary[] }) => source.summaries));
    } catch (error) {
      setMessage(error instanceof Error ? error.message : 'Unable to list summaries.');
    } finally { setBusy(false); }
  }

  async function trigger() {
    setBusy(true);
    setMessage('');
    setSummary(undefined);
    try {
      const result = await request('trigger');
      setSummaryId(result.calculationId);
      setSummaries(undefined);
      setMessage('HMRC Sandbox generated a summary. Retrieve it to review the calculation.');
    } catch (error) {
      setMessage(error instanceof Error ? error.message : 'Check the summary list before retrying.');
    } finally { setBusy(false); }
  }

  async function retrieve(id: string) {
    setBusy(true);
    setMessage('');
    setSummary(undefined);
    try {
      const result = await request('retrieve', id);
      setSummaryId(id);
      setSummary(result);
    } catch (error) {
      setMessage(error instanceof Error ? error.message : 'Unable to retrieve the summary.');
    } finally { setBusy(false); }
  }

  return (
    <div className="mt-6 rounded-2xl border-2 border-blue-400 bg-linear-to-tr from-gray-200 to-40% to-gray-50 p-4 shadow-2xl">
      <h2 className="text-center text-2xl font-extrabold">Business source summary — HMRC Sandbox</h2>
      <p className="my-3 text-sm text-gray-700">
        Review HMRC’s original and adjusted calculations for {businessType}, {taxYear}. Send all quarterly updates first.
        Later quarterly or annual updates invalidate BSAS adjustments. Adjustment amounts are changes against the original quarterly totals, not replacement totals.
      </p>
      <div className="flex flex-wrap gap-3">
        <button type="button" disabled={busy} onClick={list} className="w-fit rounded-lg bg-linear-to-tr from-blue-700 to-blue-400 px-4 py-2 font-semibold text-white shadow-sm hover:to-blue-500 disabled:cursor-not-allowed disabled:opacity-50">List summaries</button>
        <button type="button" disabled={busy} onClick={trigger} className="w-fit rounded-lg bg-linear-to-tr from-blue-700 to-blue-400 px-4 py-2 font-semibold text-white shadow-sm hover:to-blue-500 disabled:cursor-not-allowed disabled:opacity-50">Generate summary</button>
      </div>
      {summaries && (summaries.length === 0 ? <p className="my-3 text-sm text-gray-700">No summaries found.</p> : (
        <ul className="my-3 text-sm text-gray-700">
          {summaries.map((item) => (
            <li key={item.calculationId} className="border-t border-sky-100 py-3">
              <p>{item.calculationId} — {item.summaryStatus} — {item.adjustedSummary ? 'adjusted' : 'unadjusted'}</p>
              <button type="button" disabled={busy} onClick={() => retrieve(item.calculationId)} className="mt-2 rounded-lg border border-blue-500 px-3 py-2 text-sm font-semibold text-blue-800 hover:bg-blue-50 disabled:cursor-not-allowed disabled:opacity-50">Review summary</button>
            </li>
          ))}
        </ul>
      ))}
      {summaryId && !summary && <button type="button" disabled={busy} onClick={() => retrieve(summaryId)} className="mt-3 w-fit rounded-lg border border-blue-500 px-3 py-2 text-sm font-semibold text-blue-800 hover:bg-blue-50 disabled:cursor-not-allowed disabled:opacity-50">Retrieve generated summary</button>}
      {summary && (
        <div className="mt-4 text-sm text-gray-700">
          <h3 className="font-bold text-gray-900">Original calculation</h3>
          {businessType === 'uk-property' && taxYear === '2025-26' && <p className="my-3 text-sm text-gray-700">HMRC says 2025–26 UK residential finance costs are treated as tax relief and returned as zero in summary calculations. A zero does not mean no costs were reported or that relief was granted. Check the quarterly update and any tax relief separately.</p>}
          <pre className="mt-2 overflow-auto text-sm text-gray-700">{JSON.stringify(summary.adjustableSummaryCalculation, null, 2)}</pre>
          {summary.adjustments && !hasEmptyForeignAdjustments(summary, businessType) && <><h3 className="mt-4 font-bold text-gray-900">Submitted adjustments</h3><pre className="mt-2 overflow-auto text-sm text-gray-700">{JSON.stringify(summary.adjustments, null, 2)}</pre></>}
          {hasEmptyForeignAdjustments(summary, businessType) && <p className="mt-4">HMRC returned an empty adjustments object. Its list and local evidence will be checked before submitting.</p>}
          {summary.adjustedSummaryCalculation && <><h3 className="mt-4 font-bold text-gray-900">Adjusted calculation</h3><pre className="mt-2 overflow-auto text-sm text-gray-700">{JSON.stringify(summary.adjustedSummaryCalculation, null, 2)}</pre></>}
        </div>
      )}
      {summary && (
        <BsasAdjustmentForm key={`${summaryId}:${summary.summaryFingerprint}`} nino={nino} businessId={businessId} businessType={businessType}
          taxYear={taxYear} calculationId={summaryId} summaryFingerprint={summary.summaryFingerprint}
          summary={summary} adjustable={isBsasAdjustmentCandidate(summary, businessType)} />
      )}
      {message && <p role="status" className="my-3 text-sm font-semibold text-gray-700">{message}</p>}
    </div>
  );
}
