'use client';

import { useState } from 'react';
import { buildClientPayload } from '@/client/fraud/clientData';

type Entry = { submissionId: string; quarterlyType: string; note: string; outcome: string; createdAt: string; reconciliation?: { decision: string; note: string } | null };
export default function QuarterlyType({ nino, businessId, taxYear }: { nino: string; businessId: string; taxYear: string }) {
  const [type, setType] = useState<'standard' | 'calendar'>('standard');
  const [choice, setChoice] = useState<unknown>();
  const [history, setHistory] = useState<Entry[]>();
  const [note, setNote] = useState('');
  const [confirmed, setConfirmed] = useState(false);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  async function loadHistory() {
    const response = await fetch(`/api/records/quarterly-type?${new URLSearchParams({ businessId, taxYear })}`);
    const result = await response.json();
    if (!response.ok) throw new Error(result.error || 'Unable to load history.');
    setHistory(result.submissions);
  }
  async function act(action: 'retrieve' | 'update' | 'reconcile', entry?: Entry, decision?: 'received' | 'not-received') {
    setBusy(true); setMessage('');
    try {
      const clientData = await buildClientPayload();
      const extra = action === 'update' ? { submissionId: crypto.randomUUID(), quarterlyType: type, note, confirm: confirmed }
        : action === 'reconcile' ? { submissionId: entry?.submissionId, decision, note, confirm: confirmed } : {};
      const response = await fetch('/api/records/quarterly-type', { method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action, nino, businessId, taxYear, clientData, ...extra }) });
      const result = await response.json();
      if (!response.ok) throw new Error(result.error || 'HMRC could not complete the request.');
      if (action === 'retrieve') { setChoice(result.quarterlyTypeChoice); setMessage('Retrieved the latest choice reported in HMRC business details.'); }
      else {
        setChoice(undefined); setConfirmed(false);
        setMessage(action === 'update' ? 'HMRC Sandbox accepted the update. Retrieve the choice and check the dates before submitting.' : 'Your review was recorded; the original outcome remains unchanged.');
        await loadHistory();
      }
    } catch (error) {
      setChoice(undefined); setMessage(error instanceof Error ? error.message : 'Unable to complete the request.');
      if (action !== 'retrieve') { try { await loadHistory(); } catch { /* Keep the original error visible. */ } }
    } finally { setBusy(false); }
  }
  async function showHistory() {
    setBusy(true); setMessage('');
    try { await loadHistory(); } catch (error) { setMessage(error instanceof Error ? error.message : 'Unable to load history.'); }
    finally { setBusy(false); }
  }
  return <div className="mt-4 rounded-lg border border-blue-300 bg-white/60 p-4">
    <h4 className="text-xl font-bold text-gray-900">Quarterly period choice — HMRC Sandbox</h4>
    <p className="my-3 text-sm text-gray-700">Calendar periods are an election, not just a date format. HMRC only allows an update for the current tax year and not after a quarterly submission for that year. An election continues until withdrawn; transitions can affect the dates included. Check HMRC guidance and your own circumstances.</p>
    <div className="flex flex-wrap gap-3">
      <button type="button" disabled={busy} onClick={() => act('retrieve')} className="rounded-lg border border-blue-500 px-3 py-2 text-sm font-semibold text-blue-800 hover:bg-blue-50 disabled:opacity-50">Retrieve latest HMRC choice</button>
      <button type="button" disabled={busy} onClick={showHistory} className="rounded-lg border border-blue-500 px-3 py-2 text-sm font-semibold text-blue-800 hover:bg-blue-50 disabled:opacity-50">Show choice history</button>
    </div>
    {choice !== undefined && <p className="my-3 text-sm text-gray-700">{choice === null ? 'HMRC did not return a choice. This alone does not establish historical period dates.' : `Latest HMRC choice: ${JSON.stringify(choice)}`}</p>}
    <label className="mt-3 flex flex-col gap-1 text-sm font-semibold text-gray-700">Quarterly period type
      <select value={type} onChange={(event) => setType(event.target.value as 'standard' | 'calendar')} className="rounded-lg border border-gray-300 bg-white px-3 py-2"><option value="standard">Standard</option><option value="calendar">Calendar</option></select>
    </label>
    <label className="mt-3 flex flex-col gap-1 text-sm font-semibold text-gray-700">Reason for choice or reconciliation
      <textarea maxLength={500} value={note} onChange={(event) => setNote(event.target.value)} className="rounded-lg border border-gray-300 bg-white px-3 py-2" />
    </label>
    <label className="mt-3 flex items-start gap-2 text-sm text-gray-700"><input type="checkbox" checked={confirmed} onChange={(event) => setConfirmed(event.target.checked)} />I confirm this change or reconciliation and have reviewed the evidence.</label>
    <button type="button" disabled={busy || !confirmed || !note.trim()} onClick={() => act('update')} className="mt-3 rounded-lg bg-linear-to-tr from-blue-700 to-blue-400 px-4 py-2 font-semibold text-white shadow-sm hover:to-blue-500 disabled:opacity-50">Update period choice</button>
    {history && <div className="mt-4 text-sm text-gray-700">{history.length === 0 && <p>No choice updates recorded here.</p>}{history.map((entry) => <div key={entry.submissionId} className="border-t border-sky-100 py-3">
      <p>{entry.createdAt} — {entry.quarterlyType} — {entry.outcome}</p><p>{entry.note}</p>
      {entry.reconciliation && <p>Review: {entry.reconciliation.decision} — {entry.reconciliation.note}</p>}
      {(entry.outcome === 'unknown' || entry.outcome === 'pending') && !entry.reconciliation && <><p>Check HMRC and independent evidence before deciding; the current choice alone does not prove which request changed it.</p><div className="mt-2 flex flex-wrap gap-3">
        <button type="button" disabled={busy || !confirmed || !note.trim()} onClick={() => act('reconcile', entry, 'received')} className="rounded-lg border border-blue-500 px-3 py-2 font-semibold text-blue-800 hover:bg-blue-50 disabled:opacity-50">Mark received</button>
        <button type="button" disabled={busy || !confirmed || !note.trim()} onClick={() => act('reconcile', entry, 'not-received')} className="rounded-lg border border-blue-500 px-3 py-2 font-semibold text-blue-800 hover:bg-blue-50 disabled:opacity-50">Mark not received</button>
      </div></>}
    </div>)}</div>}
    {message && <p role="status" className="my-3 text-sm font-semibold text-gray-700">{message}</p>}
  </div>;
}
