'use client';

import { useEffect, useRef, useState, type FormEvent } from 'react';
import { buildClientPayload } from '@/client/fraud/clientData';
import { propertyAnnualResponseToSubmission, validatePropertyAnnualSubmission, type PropertyBusinessType } from '@/app/api/utils/propertyAnnualValidation';

type Entry = { submissionId: string; payload: unknown; outcome: string; hmrcStatus?: number; reconciliation?: { decision: string; note: string } | null };
const route = '/api/hmrc/userRestrictedAuth/annualSubmission';

export default function PropertyAnnualSummary({ nino, businessId, businessType, taxYear }: {
  nino: string; businessId: string; businessType: PropertyBusinessType; taxYear: string;
}) {
  const [draft, setDraft] = useState('');
  const [ready, setReady] = useState(false);
  const [loadAttempt, setLoadAttempt] = useState(0);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  const [confirmed, setConfirmed] = useState(false);
  const [history, setHistory] = useState<Entry[]>();
  const [current, setCurrent] = useState<unknown>();
  const [note, setNote] = useState('');
  const [checkConfirmed, setCheckConfirmed] = useState(false);
  const [annualReconciliation, setAnnualReconciliation] = useState<unknown>();
  const attempt = useRef<{ payload: string; id: string } | null>(null);

  async function retrieve() {
    const clientData = await buildClientPayload();
    const response = await fetch(route, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ action: 'retrieve', clientData, nino, businessId, businessType, taxYear }),
    });
    const body = await response.json();
    if (!response.ok) throw new Error(body.error || 'Unable to retrieve the annual summary.');
    return body.submission;
  }
  useEffect(() => {
    let cancelled = false;
    setReady(false);
    setBusy(true);
    retrieve().then((submission) => {
      const editable = submission === null ? (businessType === 'uk-property'
        ? { ukProperty: { adjustments: { nonResidentLandlord: null } } }
        : { foreignProperty: [{ ...(taxYear === '2025-26' ? { countryCode: '' } : { propertyId: '' }) }] })
        : propertyAnnualResponseToSubmission(submission, businessType, taxYear);
      if (!editable) throw new Error('The retrieved annual summary cannot safely be edited.');
      if (!cancelled) {
        setDraft(JSON.stringify(editable, null, 2));
        setReady(true);
        setMessage(submission === null ? 'No annual summary found. Review the draft before sending.' : 'Existing HMRC annual summary loaded. Review all values before replacing it.');
      }
    }).catch((error) => { if (!cancelled) setMessage(error instanceof Error ? error.message : 'Unable to retrieve the annual summary.'); })
      .finally(() => { if (!cancelled) setBusy(false); });
    return () => { cancelled = true; };
    // The parent remounts this component when its business or tax year changes.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [nino, businessId, businessType, taxYear, loadAttempt]);

  async function loadHistory() {
    const response = await fetch(`${route}?${new URLSearchParams({ businessId, taxYear })}`);
    const body = await response.json();
    if (!response.ok || !Array.isArray(body.submissions)) throw new Error(body.error || 'Unable to load annual history.');
    setHistory(body.submissions);
  }
  async function save(event: FormEvent) {
    event.preventDefault();
    if (!ready || !confirmed || busy) return;
    let submission: unknown;
    try { submission = JSON.parse(draft); } catch { setMessage('Enter valid JSON before submitting.'); return; }
    const error = validatePropertyAnnualSubmission(submission, businessType, taxYear);
    if (error) { setMessage(error); return; }
    const payload = JSON.stringify(submission);
    if (!attempt.current || attempt.current.payload !== payload) attempt.current = { payload, id: crypto.randomUUID() };
    setBusy(true); setMessage('');
    try {
      const clientData = await buildClientPayload();
      const response = await fetch(route, {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'submit', clientData, nino, businessId, businessType, taxYear,
          annualSubmission: submission, submissionId: attempt.current.id, confirm: true }),
      });
      const body = await response.json();
      if (!response.ok && body.outcome === 'failed') attempt.current = null;
      if (!response.ok) throw new Error(body.error || 'Unable to save the annual summary. Check history before retrying.');
      setConfirmed(false);
      setMessage(body.previouslySubmitted ? 'This attempt was previously accepted; retrieve the current HMRC summary.' : 'HMRC Sandbox accepted the annual summary.');
    } catch (error) { setMessage(`${error instanceof Error ? error.message : 'Unable to save.'} If the outcome is uncertain, check HMRC and history before retrying.`); }
    finally { setBusy(false); }
  }
  async function checkCurrent() {
    setBusy(true);
    try { setCurrent(await retrieve()); setMessage('Compare the current HMRC summary with the saved attempt.'); }
    catch (error) { setMessage(error instanceof Error ? error.message : 'Unable to retrieve the summary.'); }
    finally { setBusy(false); }
  }
  async function reconcileAnnualFigures() {
    setBusy(true);
    setAnnualReconciliation(undefined);
    try {
      const clientData = await buildClientPayload();
      const response = await fetch(route, {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'reconcile', clientData, nino, businessId, businessType, taxYear }),
      });
      const body = await response.json();
      if (!response.ok) throw new Error(body.error || 'Unable to reconcile annual figures.');
      setAnnualReconciliation(body.reconciliation);
    } catch (error) { setMessage(error instanceof Error ? error.message : 'Unable to reconcile annual figures.'); }
    finally { setBusy(false); }
  }
  async function reconcile(submissionId: string, decision: 'received' | 'not-received') {
    setBusy(true);
    try {
      const response = await fetch(route, { method: 'PATCH', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ submissionId, decision, note, confirm: checkConfirmed }) });
      const body = await response.json();
      if (!response.ok) throw new Error(body.error || 'Unable to record the check.');
      if (decision === 'not-received' && attempt.current?.id === submissionId) attempt.current = null;
      setNote(''); setCheckConfirmed(false); await loadHistory();
      setMessage('Your check was recorded; the original outcome remains unchanged.');
    } catch (error) { setMessage(error instanceof Error ? error.message : 'Unable to record the check.'); }
    finally { setBusy(false); }
  }

  return <section className="mt-6 rounded-2xl border-2 border-blue-400 bg-linear-to-tr from-gray-200 to-40% to-gray-50 p-4 shadow-2xl">
    <h2 className="text-center text-2xl font-extrabold">Property annual summary — HMRC Sandbox</h2>
    <p className="my-3 text-sm text-gray-700">This replaces the annual allowances and adjustments, not quarterly records. Review the entire JSON payload. {businessType === 'foreign-property' ? 'Use one entry per country in 2025–26, or per HMRC property ID from 2026–27.' : 'If adjustments are included, set nonResidentLandlord to true or false; the draft does not choose for you.'} A later annual update can invalidate BSAS adjustments.</p>
    <p className="my-3 text-sm text-gray-700">Use the <a className="text-blue-700 underline" href="https://developer.service.hmrc.gov.uk/api-documentation/docs/api/service/property-business-api/6.0/oas/page">HMRC Property v6 schema</a>; this editor does not determine eligibility. Do not submit real taxpayer data to Sandbox.</p>
    {ready && <form onSubmit={save} className="flex flex-col gap-3">
      <label className="flex flex-col gap-2 text-sm font-semibold text-gray-700">Annual submission JSON
        <textarea value={draft} onChange={(event) => { setDraft(event.target.value); setConfirmed(false); }} rows={14} spellCheck={false} className="w-full rounded-lg border border-gray-300 bg-white px-3 py-2 font-mono font-normal" />
      </label>
      <label className="flex items-start gap-2 text-sm text-gray-700"><input type="checkbox" checked={confirmed} onChange={(event) => setConfirmed(event.target.checked)} />I reviewed all figures and confirm this replaces the annual summary in HMRC Sandbox.</label>
      <button disabled={busy || !confirmed} className="w-fit rounded-lg bg-linear-to-tr from-blue-700 to-blue-400 px-4 py-2 font-semibold text-white shadow-sm hover:to-blue-500 disabled:opacity-50">Save property annual summary</button>
    </form>}
    {!ready && !busy && <button type="button" onClick={() => setLoadAttempt((value) => value + 1)} className="rounded-lg border border-blue-500 px-3 py-2 text-sm font-semibold text-blue-800 hover:bg-blue-50">Retry loading annual summary</button>}
    <div className="mt-4 flex flex-wrap gap-3">
      <button type="button" disabled={busy} onClick={async () => { setBusy(true); try { await loadHistory(); } catch (error) { setMessage(error instanceof Error ? error.message : 'Unable to load history.'); } finally { setBusy(false); } }} className="rounded-lg border border-blue-500 px-3 py-2 text-sm font-semibold text-blue-800 hover:bg-blue-50 disabled:opacity-50">Show annual submission history</button>
      <button type="button" disabled={busy} onClick={checkCurrent} className="rounded-lg border border-blue-500 px-3 py-2 text-sm font-semibold text-blue-800 hover:bg-blue-50 disabled:opacity-50">Retrieve current HMRC annual summary</button>
      <button type="button" disabled={busy} onClick={reconcileAnnualFigures} className="rounded-lg border border-blue-500 px-3 py-2 text-sm font-semibold text-blue-800 hover:bg-blue-50 disabled:opacity-50">Reconcile annual figures</button>
    </div>
    <p className="my-3 text-sm text-gray-700">Check HMRC and independent evidence before resolving an uncertain attempt. Matching figures alone do not prove which attempt was received.</p>
    {current !== undefined && <pre className="mt-2 overflow-auto text-sm text-gray-700">{JSON.stringify(current, null, 2)}</pre>}
    {annualReconciliation !== undefined && <details className="mt-3" open>
      <summary className="cursor-pointer font-semibold">Annual reconciliation — quarterly and saved records</summary>
      <p className="mt-2 text-sm text-gray-700">This is an evidence comparison only. Supplementary property values and annual adjustments are not inferred; review the shown payloads and their explanations.</p>
      <pre className="mt-2 overflow-auto text-sm text-gray-700">{JSON.stringify(annualReconciliation, null, 2)}</pre>
    </details>}
    {history && (history.length === 0 ? <p>No annual attempts recorded here.</p> : history.map((entry) => <div key={entry.submissionId} className="border-t border-sky-100 py-3 text-sm text-gray-700">
      <p>{entry.outcome} — HMRC status {entry.hmrcStatus ?? 'unknown'}</p>
      <details><summary className="cursor-pointer font-semibold">Saved payload</summary><pre className="overflow-auto">{JSON.stringify(entry.payload, null, 2)}</pre></details>
      {entry.reconciliation && <p>Check: {entry.reconciliation.decision} — {entry.reconciliation.note}</p>}
      {(entry.outcome === 'pending' || entry.outcome === 'unknown') && !entry.reconciliation && <>
        <label className="flex flex-col gap-1 font-semibold">How did you check?<textarea maxLength={500} value={note} onChange={(event) => setNote(event.target.value)} className="rounded-lg border border-gray-300 bg-white px-3 py-2" /></label>
        <label className="flex gap-2"><input type="checkbox" checked={checkConfirmed} onChange={(event) => setCheckConfirmed(event.target.checked)} />I checked the evidence and confirm my decision.</label>
        <button type="button" disabled={busy || !checkConfirmed || !note.trim()} onClick={() => reconcile(entry.submissionId, 'received')} className="mr-3 mt-2 rounded-lg border border-blue-500 px-3 py-2 font-semibold text-blue-800 hover:bg-blue-50 disabled:opacity-50">Mark received</button>
        <button type="button" disabled={busy || !checkConfirmed || !note.trim()} onClick={() => reconcile(entry.submissionId, 'not-received')} className="mt-2 rounded-lg border border-blue-500 px-3 py-2 font-semibold text-blue-800 hover:bg-blue-50 disabled:opacity-50">Mark not received</button>
      </>}
    </div>))}
    {message && <p role="status" className="my-3 text-sm font-semibold text-gray-700">{message}</p>}
  </section>;
}
