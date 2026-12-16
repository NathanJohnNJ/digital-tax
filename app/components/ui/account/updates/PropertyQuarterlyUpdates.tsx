'use client';

import { useRef, useState } from 'react';
import { buildClientPayload } from '@/client/fraud/clientData';

type PropertyType = 'uk-property' | 'foreign-property';
type Draft = {
  group: string; note: string; taxDeducted: string; rentsReceived: string; amountClaimed: string;
  broughtForward: string; foreignTaxPaidOrDeducted: string; specialWithholdingTaxOrUkTaxPaid: string;
  foreignTaxCreditRelief: string;
};
type Preview = {
  fingerprint?: string; mappingError?: string; cumulativePayload?: unknown;
  records: { id: string; date: string; recordType: string; category: string; amountGbp: string; version: number; description: string; foreignPropertyId?: string; foreignPropertyCountryCode?: string }[];
};
type Snapshot = { submissionId: string; fromDate: string; toDate: string; outcome: string; payload: unknown; propertySupplementaryValues?: unknown; reconciliation?: { decision: string; note: string } };

function blank(group: string): Draft {
  return { group, note: '', taxDeducted: '', rentsReceived: '', amountClaimed: '', broughtForward: '', foreignTaxPaidOrDeducted: '', specialWithholdingTaxOrUkTaxPaid: '', foreignTaxCreditRelief: '' };
}
function validDate(value?: string): value is string {
  if (!value || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const date = new Date(`${value}T00:00:00Z`);
  return !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === value;
}
function displayDate(value: string) {
  return new Intl.DateTimeFormat('en-GB', {
    day: 'numeric',
    month: 'long',
    year: 'numeric',
    timeZone: 'UTC',
  }).format(new Date(`${value}T00:00:00Z`));
}

export default function PropertyQuarterlyUpdates({ nino, businessId, businessType, startDate, endDate, selectedTaxYear }: {
  nino?: string; businessId?: string; businessType: PropertyType; startDate?: string; endDate?: string; selectedTaxYear?: string;
}) {
  const [drafts, setDrafts] = useState<Draft[]>([]);
  const reviewRevision = useRef(0);
  const submissionIdRef = useRef<string | undefined>(undefined);
  const [preview, setPreview] = useState<Preview>();
  const [reviewedExtras, setReviewedExtras] = useState<Record<string, unknown>[]>([]);
  const [history, setHistory] = useState<Snapshot[]>();
  const [hmrcSummary, setHmrcSummary] = useState<unknown>();
  const [confirmed, setConfirmed] = useState(false);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  const [reconcileId, setReconcileId] = useState('');
  const [decision, setDecision] = useState('');
  const [note, setNote] = useState('');
  const [rangeStart, setRangeStart] = useState<string>();
  const valid = validDate(startDate) && validDate(endDate) && startDate <= endDate;
  const endYear = valid ? Number(endDate.slice(0, 4)) : 0;
  const inferredYear = valid && endDate.slice(5) < '04-06' ? endYear - 1 : endYear;
  const taxYear = selectedTaxYear ?? `${inferredYear}-${String(inferredYear + 1).slice(-2)}`;
  const year = Number(taxYear.slice(0, 4));
  const fromDate = rangeStart ?? `${year}-04-06`;
  const foreignGroupLabel = year === 2025 ? 'Country code (ISO alpha-3)' : 'HMRC property ID';

  function change(index: number, field: keyof Draft, value: string) {
    reviewRevision.current += 1;
    setDrafts((existing) => existing.map((draft, i) => i === index ? { ...draft, [field]: value } : draft));
    setPreview(undefined);
    setConfirmed(false);
  }
  function extrasForReview() {
    return drafts.map((draft) => Object.fromEntries(Object.entries(draft)
      .filter(([key, value]) => key === 'group' || key === 'note' || value !== '')
      .map(([key, value]) => [key, key === 'foreignTaxCreditRelief' ? value === 'yes' : value])));
  }
  async function review() {
    if (!businessId || !endDate || !valid) return;
    setBusy(true); setMessage(''); setPreview(undefined); setConfirmed(false);
    const revision = ++reviewRevision.current;
    const extras = extrasForReview();
    try {
      const response = await fetch('/api/records/quarterly-preview', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ businessId, businessType, taxYear, fromDate, toDate: endDate, extras }),
      });
      const result = await response.json();
      if (!response.ok) throw new Error(result.error || 'Unable to review records.');
      if (revision !== reviewRevision.current) return;
      submissionIdRef.current = crypto.randomUUID();
      setReviewedExtras(extras); setPreview(result);
    } catch (error) { if (revision === reviewRevision.current) setMessage(error instanceof Error ? error.message : 'Unable to review records.'); }
    finally { setBusy(false); }
  }
  async function submit() {
    if (!nino || !businessId || !endDate || !preview?.fingerprint || !confirmed || busy) return;
    setBusy(true); setMessage('');
    const submissionId = submissionIdRef.current ?? crypto.randomUUID();
    submissionIdRef.current = submissionId;
    try {
      const clientData = await buildClientPayload();
      const response = await fetch('/api/records/quarterly-submit', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ submissionId, fingerprint: preview.fingerprint, nino, businessId, businessType, taxYear, fromDate, toDate: endDate, extras: reviewedExtras, confirm: true, clientData }),
      });
      const result = await response.json();
      if (!response.ok) throw new Error(result.error || 'Check HMRC before retrying.');
      setMessage(`HMRC Sandbox received the update. Submission reference: ${submissionId}`);
      submissionIdRef.current = undefined;
      setPreview(undefined); setConfirmed(false);
    } catch (error) { setMessage(`${error instanceof Error ? error.message : 'Check HMRC before retrying.'} Submission reference: ${submissionId}`); }
    finally { setBusy(false); }
  }
  async function loadHistory() {
    if (!businessId) return;
    setBusy(true); setMessage('');
    try {
      const response = await fetch(`/api/records/submissions?${new URLSearchParams({ businessId, taxYear })}`);
      const result = await response.json();
      if (!response.ok) throw new Error(result.error || 'Unable to load history.');
      setHistory(result.submissions);
    } catch (error) { setMessage(error instanceof Error ? error.message : 'Unable to load history.'); }
    finally { setBusy(false); }
  }
  async function retrieveHmrc() {
    if (!nino || !businessId) return;
    setBusy(true); setMessage(''); setHmrcSummary(undefined);
    try {
      const clientData = await buildClientPayload();
      const response = await fetch('/api/hmrc/userRestrictedAuth/propertyQuarterlyHistory', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ nino, businessId, businessType, taxYear, clientData }),
      });
      const result = await response.json();
      if (!response.ok) throw new Error(result.error || 'Unable to retrieve HMRC summary.');
      setHmrcSummary(result);
    } catch (error) { setMessage(error instanceof Error ? error.message : 'Unable to retrieve HMRC summary.'); }
    finally { setBusy(false); }
  }
  async function reconcile() {
    if (!reconcileId || !decision || !note.trim()) return;
    setBusy(true); setMessage('');
    try {
      const response = await fetch('/api/records/submissions', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ submissionId: reconcileId, decision, note, confirm: true }),
      });
      const result = await response.json();
      if (!response.ok) throw new Error(result.error || 'Unable to record the check.');
      setReconcileId(''); setDecision(''); setNote('');
      setMessage('Your check was recorded; the original outcome remains unchanged.');
      const historyResponse = await fetch(`/api/records/submissions?${new URLSearchParams({ businessId: businessId!, taxYear })}`);
      if (historyResponse.ok) setHistory((await historyResponse.json()).submissions);
    } catch (error) { setMessage(error instanceof Error ? error.message : 'Unable to record the check.'); }
    finally { setBusy(false); }
  }
  if (!valid || !nino || !businessId || year < 2025) return (
    <div className="mt-6 rounded-2xl border-2 border-blue-400 bg-linear-to-tr from-gray-200 to-40% to-gray-50 p-4 shadow-md">
      <p className="text-center text-gray-700">Select a valid property business and quarterly period from 2025–26 onward.</p>
    </div>
  );
  const fields: [keyof Draft, string][] = businessType === 'uk-property'
    ? [['taxDeducted', 'Tax deducted'], ['rentsReceived', 'Rent-a-Room rents received'], ['amountClaimed', 'Rent-a-Room amount claimed'], ['broughtForward', 'Unused residential finance costs brought into this tax year']]
    : [['foreignTaxPaidOrDeducted', 'Foreign tax paid or deducted'], ['specialWithholdingTaxOrUkTaxPaid', 'Special withholding or UK tax paid'], ['broughtForward', 'Unused residential finance costs brought into this tax year']];

  return (
    <div className="mt-6 flex w-full flex-col rounded-2xl border-2 border-blue-400 bg-linear-to-tr from-gray-200 to-40% to-gray-50 p-4 shadow-2xl">
      <h2 className="text-center text-2xl font-extrabold">Property quarterly update — HMRC Sandbox</h2>
      <p className="my-3 text-sm text-gray-700">Business {businessId}; {taxYear}; cumulative records from {fromDate} to {endDate}.</p>
      <p className="my-3 text-sm text-gray-700">This replaces HMRC’s cumulative figures. Review all records and supplementary values, including anything previously sent. Expenses are unadjusted; categorisation does not determine tax eligibility. Separate residential finance costs from other finance costs. Later updates can invalidate year-end adjustments.</p>
      <label className="flex flex-col gap-1 text-sm font-semibold text-gray-700">Reporting start date
        <input type="date" value={fromDate} onChange={(event) => { reviewRevision.current += 1; setRangeStart(event.target.value); setPreview(undefined); setConfirmed(false); }}
          className="rounded-lg border border-gray-300 bg-white px-3 py-2" />
      </label>
      <p className="my-3 text-sm text-gray-700">Check the start date against the business&apos;s HMRC election and commencement, including calendar-election transitions. HMRC validates the submitted dates; these links are not proof of an obligation.</p>
      <fieldset disabled={busy} className="rounded-lg border border-blue-300 bg-white/60 p-4">
        <legend className="px-2 text-xl font-bold text-gray-900">Supplementary values</legend>
        <p className="my-3 text-sm text-gray-700">Add values that are not transaction records where applicable. Leave a field blank only when it should not be sent. Include an explanation for every entry; it is retained in submission history. Brought-forward amounts are unused prior-year balances, not this year’s costs.</p>
        {drafts.map((draft, index) => (
          <div key={index} className="my-4 border-t border-sky-100 pt-3">
            {businessType === 'foreign-property' && <label className="flex flex-col gap-1 text-sm font-semibold text-gray-700">{foreignGroupLabel}<input value={draft.group} onChange={(event) => change(index, 'group', event.target.value)} className="rounded-lg border border-gray-300 bg-white px-3 py-2" /></label>}
            <div className="mt-3 grid gap-3 md:grid-cols-2">
              {fields.map(([name, label]) => <label key={name} className="flex flex-col gap-1 text-sm font-semibold text-gray-700">{label}<input type="number" min="0" step="0.01" value={draft[name]} onChange={(event) => change(index, name, event.target.value)} className="rounded-lg border border-gray-300 bg-white px-3 py-2" /></label>)}
              {businessType === 'foreign-property' && <label className="flex flex-col gap-1 text-sm font-semibold text-gray-700">Claim foreign tax credit relief<select value={draft.foreignTaxCreditRelief} onChange={(event) => change(index, 'foreignTaxCreditRelief', event.target.value)} className="rounded-lg border border-gray-300 bg-white px-3 py-2"><option value="">Not supplied</option><option value="yes">Yes</option><option value="no">No</option></select></label>}
            </div>
            <label className="mt-3 flex flex-col gap-1 text-sm font-semibold text-gray-700">Explanation<textarea maxLength={500} value={draft.note} onChange={(event) => change(index, 'note', event.target.value)} className="rounded-lg border border-gray-300 bg-white px-3 py-2" /></label>
            <button type="button" onClick={() => { reviewRevision.current += 1; setDrafts(drafts.filter((_, i) => i !== index)); setPreview(undefined); setConfirmed(false); }} className="mt-2 rounded-lg border border-blue-500 px-3 py-2 text-sm font-semibold text-blue-800 hover:bg-blue-50">Remove entry</button>
          </div>
        ))}
        {(businessType === 'foreign-property' || drafts.length === 0) && <button type="button" onClick={() => { reviewRevision.current += 1; setDrafts([...drafts, blank(businessType === 'uk-property' ? 'uk' : '')]); setPreview(undefined); setConfirmed(false); }} className="mt-3 rounded-lg border border-blue-500 px-3 py-2 text-sm font-semibold text-blue-800 hover:bg-blue-50">Add supplementary values</button>}
      </fieldset>
      <button type="button" onClick={review} disabled={busy} className="mt-4 w-fit rounded-lg bg-linear-to-tr from-blue-700 to-blue-400 px-4 py-2 font-semibold text-white shadow-sm hover:to-blue-500 disabled:cursor-not-allowed disabled:opacity-50">Review saved records</button>
      {preview && <div className="mt-4 text-sm text-gray-700">
        <p className="font-semibold">Environment: HMRC Sandbox; business: {businessId}; tax year: {taxYear}; period: {displayDate(fromDate)} to {displayDate(endDate)}.</p>
        {preview.mappingError && <p role="alert" className="font-semibold text-red-700">{preview.mappingError}</p>}
        {preview.records.length === 0 ? <p>No active records in this range.</p> : <details><summary className="cursor-pointer font-semibold">Included records</summary><ul>{preview.records.map((record) => <li key={record.id}>{record.date} — {record.recordType} — {record.category}: £{record.amountGbp} — {record.description || 'No description'} (version {record.version}) {record.foreignPropertyId || record.foreignPropertyCountryCode || ''}</li>)}</ul></details>}
        {preview.fingerprint && <><h3 className="mt-3 font-bold">Exact proposed HMRC payload</h3><pre className="mt-2 overflow-auto text-sm text-gray-700">{JSON.stringify(preview.cumulativePayload, null, 2)}</pre><label className="mt-3 flex items-start gap-2"><input type="checkbox" checked={confirmed} onChange={(event) => setConfirmed(event.target.checked)} className="mt-1" />I reviewed the records and all supplementary values, including omitted values, and understand this replaces the Sandbox cumulative update.</label><button type="button" onClick={submit} disabled={!confirmed || busy} className="mt-4 w-fit rounded-lg bg-linear-to-tr from-blue-700 to-blue-400 px-4 py-2 font-semibold text-white shadow-sm hover:to-blue-500 disabled:cursor-not-allowed disabled:opacity-50">Submit reviewed update</button></>}
      </div>}
      <div className="mt-4 flex flex-wrap gap-3"><button type="button" onClick={loadHistory} disabled={busy} className="w-fit rounded-lg border border-blue-500 px-3 py-2 text-sm font-semibold text-blue-800 hover:bg-blue-50 disabled:opacity-50">Review submission history</button><button type="button" onClick={retrieveHmrc} disabled={busy} className="w-fit rounded-lg border border-blue-500 px-3 py-2 text-sm font-semibold text-blue-800 hover:bg-blue-50 disabled:opacity-50">Retrieve latest HMRC summary</button></div>
      {hmrcSummary !== undefined && <pre className="mt-2 overflow-auto text-sm text-gray-700">{JSON.stringify(hmrcSummary, null, 2)}</pre>}
      {history && <div className="mt-4 text-sm text-gray-700">{history.length === 0 ? <p>No record submissions found.</p> : history.map((item) => <div key={item.submissionId} className="border-t border-sky-100 py-3"><p>{item.fromDate} to {item.toDate}: {item.outcome} — {item.submissionId}</p><details><summary className="cursor-pointer font-semibold">Submission evidence</summary><pre className="overflow-auto">{JSON.stringify({ payload: item.payload, supplementaryValues: item.propertySupplementaryValues }, null, 2)}</pre></details>{item.reconciliation && <p>Check: {item.reconciliation.decision} — {item.reconciliation.note}</p>}{(item.outcome === 'pending' || item.outcome === 'unknown') && !item.reconciliation && <><p>Check HMRC before submitting again, then record your check.</p><button type="button" onClick={() => { setReconcileId(item.submissionId); setDecision(''); setNote(''); }} className="mt-2 rounded-lg border border-blue-500 px-3 py-2 font-semibold text-blue-800 hover:bg-blue-50">Record HMRC check</button>{reconcileId === item.submissionId && <div className="mt-3"><label className="flex gap-2"><input type="radio" name="check" checked={decision === 'received'} onChange={() => setDecision('received')} />Received</label><label className="flex gap-2"><input type="radio" name="check" checked={decision === 'not-received'} onChange={() => setDecision('not-received')} />Not received</label><label className="flex flex-col gap-1 font-semibold">How did you check?<textarea value={note} maxLength={500} onChange={(event) => setNote(event.target.value)} className="rounded-lg border border-gray-300 bg-white px-3 py-2" /></label><button type="button" disabled={busy || !decision || !note.trim()} onClick={reconcile} className="mt-2 rounded-lg bg-linear-to-tr from-blue-700 to-blue-400 px-4 py-2 font-semibold text-white shadow-sm hover:to-blue-500 disabled:opacity-50">Save check</button></div>}</>}</div>)}</div>}
      {message && <p role="status" className="my-3 text-sm font-semibold text-gray-700">{message}</p>}
    </div>
  );
}
