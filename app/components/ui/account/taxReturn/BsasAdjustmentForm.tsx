'use client';

import { useState } from 'react';
import { buildClientPayload } from '@/client/fraud/clientData';
import { bsasFields, buildBsasAdjustments, type AdjustmentLine, type AccountingBasis } from '@/lib/bsasAdjustments';
import { compareBsasTotals, type BsasTotalComparison } from '@/lib/compareBsasTotals';
import type { RecordBusinessType } from '@/lib/digitalRecords';

type QuarterlySnapshot = { submissionId: string; fromDate: string; toDate: string; outcome: string; payload: unknown; reconciliation?: { decision: string; note: string } | null };
type AdjustmentSnapshot = { submissionId: string; calculationId: string; accountingBasis: string; payload: unknown; adjustmentLines: unknown; outcome: string; reconciliation?: { decision: string; note: string } };
type Draft = { group: string; section: AdjustmentLine['section']; field: string; amount: string; reason: AdjustmentLine['reason']; explanation: string };

export default function BsasAdjustmentForm({ nino, businessId, businessType, taxYear, calculationId, summaryFingerprint, summary, adjustable }: {
  nino: string; businessId: string; businessType: RecordBusinessType; taxYear: string; calculationId: string; summaryFingerprint: string; summary: unknown; adjustable: boolean;
}) {
  const year = Number(taxYear.slice(0, 4));
  const [basis, setBasis] = useState<AccountingBasis>('cash');
  const [zero, setZero] = useState(false);
  const [drafts, setDrafts] = useState<Draft[]>([]);
  const [quarterly, setQuarterly] = useState<QuarterlySnapshot>();
  const [history, setHistory] = useState<AdjustmentSnapshot[]>();
  const [busy, setBusy] = useState(false);
  const [confirm, setConfirm] = useState(false);
  const [message, setMessage] = useState('');
  const [reconcileId, setReconcileId] = useState('');
  const [decision, setDecision] = useState('');
  const [note, setNote] = useState('');
  const mapped = buildBsasAdjustments(businessType, year, basis, zero, zero ? [] : drafts);
  const comparison = quarterly && compareBsasTotals(businessType, year, quarterly, summary);

  function comparisonLine(label: string, value?: BsasTotalComparison) {
    const pounds = (pence: number) => `£${(pence / 100).toFixed(2)}`;
    return <p>{label}: {value
      ? `reported quarterly subtotal ${pounds(value.quarterly)}; original HMRC total ${pounds(value.hmrc)}; HMRC minus subtotal ${pounds(value.difference)}.`
      : 'Comparison unavailable; review the original calculation and snapshot manually.'}</p>;
  }

  function change(index: number, patch: Partial<Draft>) {
    setDrafts((existing) => existing.map((draft, i) => i === index ? { ...draft, ...patch } : draft));
    setConfirm(false);
  }
  async function reviewQuarterly() {
    setBusy(true); setMessage(''); setQuarterly(undefined); setConfirm(false);
    try {
      const response = await fetch(`/api/records/submissions?${new URLSearchParams({ businessId, taxYear })}`);
      const result = await response.json();
      if (!response.ok) throw new Error(result.error || 'Unable to load quarterly submissions.');
      const latest = (result.submissions as QuarterlySnapshot[]).find((item) => item.outcome === 'succeeded'
        || ((item.outcome === 'pending' || item.outcome === 'unknown') && item.reconciliation?.decision === 'received'));
      if (!latest) throw new Error('No successful or checked-received quarterly submission found.');
      setQuarterly(latest);
    } catch (error) { setMessage(error instanceof Error ? error.message : 'Unable to load quarterly submissions.'); }
    finally { setBusy(false); }
  }
  async function submit() {
    if (!adjustable || !mapped.ok || !quarterly || !confirm || busy) return;
    setBusy(true); setMessage('');
    const submissionId = crypto.randomUUID();
    try {
      const clientData = await buildClientPayload();
      const response = await fetch('/api/records/bsas-adjustments', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ submissionId, quarterlySubmissionId: quarterly.submissionId, summaryFingerprint, nino, businessId, businessType, taxYear, calculationId,
          accountingBasis: basis, zeroAdjustments: zero, lines: zero ? [] : drafts, confirm: true, clientData }),
      });
      const result = await response.json();
      if (!response.ok) throw new Error(result.error || 'Check HMRC before retrying.');
      setMessage(`HMRC Sandbox received the adjustments. Reference: ${submissionId}`);
      setConfirm(false);
    } catch (error) { setMessage(`${error instanceof Error ? error.message : 'Check HMRC before retrying.'} Reference: ${submissionId}`); }
    finally { setBusy(false); }
  }
  async function loadHistory() {
    setBusy(true); setMessage('');
    try {
      const response = await fetch(`/api/records/bsas-adjustments?${new URLSearchParams({ businessId, taxYear })}`);
      const result = await response.json();
      if (!response.ok) throw new Error(result.error || 'Unable to load adjustment history.');
      setHistory(result.submissions);
    } catch (error) { setMessage(error instanceof Error ? error.message : 'Unable to load adjustment history.'); }
    finally { setBusy(false); }
  }
  async function reconcile() {
    if (!reconcileId || !decision || !note.trim()) return;
    setBusy(true); setMessage('');
    try {
      const response = await fetch('/api/records/bsas-adjustments', {
        method: 'PATCH', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ submissionId: reconcileId, decision, note, confirm: true }),
      });
      const result = await response.json();
      if (!response.ok) throw new Error(result.error || 'Unable to record the check.');
      setReconcileId(''); setDecision(''); setNote('');
      setMessage('Your check was recorded; the original outcome remains unchanged.');
      const refreshed = await fetch(`/api/records/bsas-adjustments?${new URLSearchParams({ businessId, taxYear })}`);
      if (refreshed.ok) setHistory((await refreshed.json()).submissions);
    } catch (error) { setMessage(error instanceof Error ? error.message : 'Unable to record the check.'); }
    finally { setBusy(false); }
  }
  return (
    <fieldset disabled={busy} className="mt-4 rounded-lg border border-blue-300 bg-white/60 p-4">
      <legend className="px-2 text-xl font-bold text-gray-900">Accounting and tax adjustments</legend>
      {!adjustable && <p className="my-3 text-sm text-gray-700">This summary is not adjustable. Review the adjustment history below or generate a new summary.</p>}
      <p className="my-3 text-sm text-gray-700">Review the original HMRC calculation above against the latest final quarterly snapshot. A 31 March date alone does not prove a calendar election or that the final obligation is fulfilled; check the reporting period and obligations for this tax year with HMRC. Enter signed changes against the original totals, not replacement totals. Every adjustment needs an explanation. Correct transaction errors in your digital records and resubmit before generating a new summary. HMRC may reject values that would produce an invalid result.</p>
      <label className="flex flex-col gap-1 text-sm font-semibold text-gray-700">Accounting basis
        <select value={basis} onChange={(event) => { setBasis(event.target.value as AccountingBasis); setConfirm(false); }} className="rounded-lg border border-gray-300 bg-white px-3 py-2"><option value="cash">Cash basis</option><option value="traditional">Traditional accounting</option></select>
      </label>
      <p className="my-3 text-sm text-gray-700">Cash basis is the default. Accrual and prepayment adjustments use traditional accounting; tax adjustments may apply under either basis. This selection is recorded with the submission and does not elect a basis with HMRC.</p>
      <label className="flex items-start gap-2 text-sm text-gray-700"><input type="checkbox" checked={zero} onChange={(event) => { setZero(event.target.checked); setConfirm(false); }} className="mt-1" />No adjustments are needed</label>
      {!zero && <><button type="button" onClick={() => { setDrafts([...drafts, { group: businessType === 'self-employment' ? 'self' : businessType === 'uk-property' ? 'uk' : '', section: 'income', field: '', amount: '', reason: 'tax', explanation: '' }]); setConfirm(false); }} className="mt-3 rounded-lg border border-blue-500 px-3 py-2 text-sm font-semibold text-blue-800 hover:bg-blue-50">Add adjustment</button>
        {drafts.map((draft, index) => <div key={index} className="mt-4 border-t border-sky-100 pt-3">
          {businessType === 'foreign-property' && <label className="flex flex-col gap-1 text-sm font-semibold text-gray-700">{year === 2025 ? 'Country code (ISO alpha-3)' : 'HMRC property ID'}<input value={draft.group} onChange={(event) => change(index, { group: event.target.value })} className="rounded-lg border border-gray-300 bg-white px-3 py-2" /></label>}
          <div className="mt-3 grid gap-3 md:grid-cols-2">
            <label className="flex flex-col gap-1 text-sm font-semibold text-gray-700">Adjustment section<select value={draft.section} onChange={(event) => change(index, { section: event.target.value as Draft['section'], field: '' })} className="rounded-lg border border-gray-300 bg-white px-3 py-2"><option value="income">Income</option><option value="expenses">Expenses</option>{businessType === 'self-employment' && <option value="additions">Disallowable expense additions</option>}</select></label>
            <label className="flex flex-col gap-1 text-sm font-semibold text-gray-700">HMRC category<select value={draft.field} onChange={(event) => change(index, { field: event.target.value })} className="rounded-lg border border-gray-300 bg-white px-3 py-2"><option value="">Select category</option>{bsasFields(businessType, year, draft.section).map((field) => <option value={field} key={field}>{field}</option>)}</select></label>
            <label className="flex flex-col gap-1 text-sm font-semibold text-gray-700">Change in pounds<input type="number" step="0.01" value={draft.amount} onChange={(event) => change(index, { amount: event.target.value })} className="rounded-lg border border-gray-300 bg-white px-3 py-2" /></label>
            <label className="flex flex-col gap-1 text-sm font-semibold text-gray-700">Reason type<select value={draft.reason} onChange={(event) => change(index, { reason: event.target.value as Draft['reason'] })} className="rounded-lg border border-gray-300 bg-white px-3 py-2"><option value="tax">Tax treatment</option><option value="accounting">Accrual or prepayment</option><option value="other">Other</option></select></label>
          </div>
          <label className="mt-3 flex flex-col gap-1 text-sm font-semibold text-gray-700">Explanation<textarea maxLength={500} value={draft.explanation} onChange={(event) => change(index, { explanation: event.target.value })} className="rounded-lg border border-gray-300 bg-white px-3 py-2" /></label>
          <button type="button" onClick={() => { setDrafts(drafts.filter((_, i) => i !== index)); setConfirm(false); }} className="mt-2 rounded-lg border border-blue-500 px-3 py-2 text-sm font-semibold text-blue-800 hover:bg-blue-50">Remove adjustment</button>
        </div>)}</>}
      {businessType !== 'self-employment' && year === 2025 && <p className="my-3 text-sm text-gray-700">HMRC documents that 2025–26 BSAS residential finance-cost adjustments can be accepted but are not reflected in the summary calculation. Check the quarterly finance costs and any tax relief separately; acceptance does not confirm relief.</p>}
      {businessType !== 'self-employment' && year >= 2026 && <p className="my-3 text-sm text-gray-700">For 2026–27 onward, change current residential finance costs through the property quarterly update rather than BSAS.</p>}
      <button type="button" onClick={reviewQuarterly} className="mt-4 rounded-lg border border-blue-500 px-3 py-2 text-sm font-semibold text-blue-800 hover:bg-blue-50">Review latest quarterly snapshot</button>
      {quarterly && <div className="mt-3 text-sm text-gray-700"><p>{quarterly.fromDate} to {quarterly.toDate} — {quarterly.submissionId}</p>{quarterly.outcome !== 'succeeded' && <p>You recorded this uncertain attempt as received. This is your check, not proof which attempt HMRC received; review independent evidence. The server will also compare HMRC’s current quarterly figures before submitting.</p>}<pre className="mt-2 overflow-auto">{JSON.stringify(quarterly.payload, null, 2)}</pre></div>}
      {comparison && <div className="mt-3 text-sm text-gray-700">
        <h3 className="font-bold">Quarterly inputs and original calculation</h3>
        <p>These are sums of reported amounts, not a reconciliation or a test of correctness. Omitted fields are not assumed to be zero. Property expense subtotals exclude residential finance costs, brought-forward costs and rent-a-room relief; tax deductions are excluded from income. Allowances, disallowable expenses and other annual inputs are not included. HMRC totals can legitimately differ. Review all figures and tax treatment manually.</p>
        {comparisonLine('Income', comparison.income)}
        {comparisonLine('Expenses', comparison.expenses)}
      </div>}
      {mapped.ok ? <><h3 className="mt-4 font-bold">Proposed HMRC adjustment payload</h3><pre className="mt-2 overflow-auto text-sm text-gray-700">{JSON.stringify(mapped.payload, null, 2)}</pre></> : drafts.length > 0 && <p role="alert" className="my-3 text-sm font-semibold text-red-700">{mapped.error}</p>}
      <label className="mt-3 flex items-start gap-2 text-sm text-gray-700"><input type="checkbox" checked={confirm} onChange={(event) => setConfirm(event.target.checked)} className="mt-1" />I checked that this is the final quarterly update for the tax year, compared the HMRC original calculation with the quarterly snapshot, and reviewed these adjustments and explanations.</label>
      <button type="button" onClick={submit} disabled={!adjustable || !mapped.ok || !quarterly || !confirm} className="mt-4 w-fit rounded-lg bg-linear-to-tr from-blue-700 to-blue-400 px-4 py-2 font-semibold text-white shadow-sm hover:to-blue-500 disabled:cursor-not-allowed disabled:opacity-50">Submit adjustments to HMRC Sandbox</button>
      <button type="button" onClick={loadHistory} className="ml-3 mt-4 rounded-lg border border-blue-500 px-3 py-2 text-sm font-semibold text-blue-800 hover:bg-blue-50">Review adjustment history</button>
      {history && <div className="mt-4 text-sm text-gray-700">{history.length === 0 ? <p>No adjustment submissions found.</p> : history.map((item) => <div key={item.submissionId} className="border-t border-sky-100 py-3"><p>{item.outcome} — {item.submissionId} — {item.accountingBasis}</p><details><summary className="cursor-pointer font-semibold">Adjustment evidence</summary><pre className="overflow-auto">{JSON.stringify({ calculationId: item.calculationId, payload: item.payload, lines: item.adjustmentLines }, null, 2)}</pre></details>{item.reconciliation && <p>Check: {item.reconciliation.decision} — {item.reconciliation.note}</p>}{(item.outcome === 'pending' || item.outcome === 'unknown') && !item.reconciliation && <><p>Check HMRC before submitting again, then record your check.</p><button type="button" onClick={() => { setReconcileId(item.submissionId); setDecision(''); setNote(''); }} className="mt-2 rounded-lg border border-blue-500 px-3 py-2 font-semibold text-blue-800 hover:bg-blue-50">Record HMRC check</button>{reconcileId === item.submissionId && <div className="mt-3"><label className="flex gap-2"><input type="radio" name="bsas-check" checked={decision === 'received'} onChange={() => setDecision('received')} />Received</label><label className="flex gap-2"><input type="radio" name="bsas-check" checked={decision === 'not-received'} onChange={() => setDecision('not-received')} />Not received</label><label className="flex flex-col gap-1 font-semibold">How did you check?<textarea value={note} maxLength={500} onChange={(event) => setNote(event.target.value)} className="rounded-lg border border-gray-300 bg-white px-3 py-2" /></label><button type="button" disabled={!decision || !note.trim()} onClick={reconcile} className="mt-2 rounded-lg bg-linear-to-tr from-blue-700 to-blue-400 px-4 py-2 font-semibold text-white shadow-sm hover:to-blue-500 disabled:opacity-50">Save check</button></div>}</>}</div>)}</div>}
      {message && <p role="status" className="my-3 text-sm font-semibold text-gray-700">{message}</p>}
    </fieldset>
  );
}
