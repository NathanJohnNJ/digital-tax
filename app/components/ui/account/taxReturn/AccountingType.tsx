'use client';

import { useState } from 'react';
import { buildClientPayload } from '@/client/fraud/clientData';

type Entry = { submissionId: string; accountingType: 'CASH' | 'ACCRUAL'; note: string; outcome: string; createdAt: string; reconciliation?: { decision: string; note: string } | null };

export default function AccountingType({ nino, businessId, taxYear }: { nino: string; businessId: string; taxYear: string }) {
  const [basis, setBasis] = useState<'CASH' | 'ACCRUAL'>('CASH');
  const [recorded, setRecorded] = useState<string>();
  const [note, setNote] = useState('');
  const [history, setHistory] = useState<Entry[]>();
  const [confirmed, setConfirmed] = useState(false);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');

  async function loadHistory() {
    const response = await fetch(`/api/records/accounting-type?${new URLSearchParams({ businessId, taxYear })}`);
    const body = await response.json();
    if (!response.ok) throw new Error(body.error || 'Unable to load history.');
    setHistory(body.submissions);
  }
  async function act(action: 'retrieve' | 'update' | 'reconcile', entry?: Entry, decision?: 'received' | 'not-received') {
    setBusy(true); setMessage('');
    try {
      const clientData = await buildClientPayload();
      const extra = action === 'update'
        ? { submissionId: crypto.randomUUID(), accountingType: basis, note, confirm: confirmed }
        : action === 'reconcile' ? { submissionId: entry?.submissionId, decision, note, confirm: confirmed } : {};
      const response = await fetch('/api/records/accounting-type', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action, nino, businessId, taxYear, clientData, ...extra }),
      });
      const body = await response.json();
      if (!response.ok) throw new Error(body.error || 'HMRC could not complete the request.');
      if (action === 'retrieve') {
        setRecorded(body.accountingType);
        setMessage('Retrieved the accounting type currently on HMRC Sandbox.');
      } else {
        setRecorded(undefined);
        setConfirmed(false);
        setMessage(action === 'update' ? 'Accounting type updated. Retrieve it to check before adjusting the summary.' : 'Review recorded. Retrieval shows the current setting, not proof of which request changed it.');
        await loadHistory();
      }
    } catch (error) {
      setRecorded(undefined);
      setMessage(error instanceof Error ? error.message : 'Unable to complete the request.');
      if (action !== 'retrieve') {
        try { await loadHistory(); } catch { /* Keep the original error visible. */ }
      }
    } finally { setBusy(false); }
  }
  async function showHistory() {
    setBusy(true); setMessage('');
    try { await loadHistory(); } catch (error) { setMessage(error instanceof Error ? error.message : 'Unable to load history.'); }
    finally { setBusy(false); }
  }

  return (
    <div className="mt-6 rounded-2xl border-2 border-blue-400 bg-linear-to-tr from-gray-200 to-40% to-gray-50 p-4 shadow-2xl">
      <h2 className="text-center text-2xl font-extrabold">Accounting type — HMRC Sandbox</h2>
      <p className="my-3 text-sm text-gray-700">Cash basis records money received and paid; traditional accounting records income and expenses when incurred. Check your records and eligibility before changing the type. This election does not change record dates or calculate adjustments for you. After a change, generate and review a fresh business source summary before submitting adjustments.</p>
      <div className="flex flex-wrap gap-3">
        <button type="button" disabled={busy} onClick={() => act('retrieve')} className="w-fit rounded-lg bg-linear-to-tr from-blue-700 to-blue-400 px-4 py-2 font-semibold text-white shadow-sm hover:to-blue-500 disabled:cursor-not-allowed disabled:opacity-50">Retrieve HMRC accounting type</button>
        <button type="button" disabled={busy} onClick={showHistory} className="w-fit rounded-lg border border-blue-500 px-3 py-2 text-sm font-semibold text-blue-800 hover:bg-blue-50 disabled:cursor-not-allowed disabled:opacity-50">Show update history</button>
      </div>
      {recorded && <p className="my-3 text-sm text-gray-700">HMRC currently records: {recorded === 'CASH' ? 'cash basis' : 'traditional accounting'}.</p>}
      <label className="mt-4 block text-sm font-semibold text-gray-700">Accounting type
        <select value={basis} onChange={(event) => setBasis(event.target.value as 'CASH' | 'ACCRUAL')} className="mt-1 block w-full rounded-lg border border-gray-300 bg-white p-2 text-gray-900">
          <option value="CASH">Cash basis</option><option value="ACCRUAL">Traditional accounting (accrual)</option>
        </select>
      </label>
      <label className="mt-3 block text-sm font-semibold text-gray-700">Reason for update or reconciliation
        <textarea value={note} maxLength={500} onChange={(event) => setNote(event.target.value)} className="mt-1 block w-full rounded-lg border border-gray-300 bg-white p-2 text-gray-900" />
      </label>
      <label className="mt-3 flex items-start gap-2 text-sm text-gray-700"><input type="checkbox" checked={confirmed} onChange={(event) => setConfirmed(event.target.checked)} />I confirm the selected update or reconciliation and have reviewed the evidence.</label>
      <button type="button" disabled={busy || !confirmed || !note.trim()} onClick={() => act('update')} className="mt-3 w-fit rounded-lg bg-linear-to-tr from-blue-700 to-blue-400 px-4 py-2 font-semibold text-white shadow-sm hover:to-blue-500 disabled:cursor-not-allowed disabled:opacity-50">Update accounting type</button>
      {history && <div className="mt-4 text-sm text-gray-700"><h3 className="font-bold text-gray-900">Update history</h3>
        {history.length === 0 && <p>No accounting type updates recorded here.</p>}
        {history.map((entry) => <div key={entry.submissionId} className="border-t border-sky-100 py-3">
          <p>{entry.createdAt} — {entry.accountingType} — {entry.outcome}</p><p>{entry.note}</p>
          {entry.reconciliation && <p>Review: {entry.reconciliation.decision} — {entry.reconciliation.note}</p>}
          {(entry.outcome === 'pending' || entry.outcome === 'unknown') && !entry.reconciliation && <>
            <p>Retrieve the current type and check independent evidence before deciding; the current value alone cannot prove this request was received.</p>
            <div className="mt-2 flex flex-wrap gap-3">
              <button type="button" disabled={busy || !confirmed || !note.trim()} onClick={() => act('reconcile', entry, 'received')} className="rounded-lg border border-blue-500 px-3 py-2 font-semibold text-blue-800 hover:bg-blue-50 disabled:cursor-not-allowed disabled:opacity-50">Mark received</button>
              <button type="button" disabled={busy || !confirmed || !note.trim()} onClick={() => act('reconcile', entry, 'not-received')} className="rounded-lg border border-blue-500 px-3 py-2 font-semibold text-blue-800 hover:bg-blue-50 disabled:cursor-not-allowed disabled:opacity-50">Mark not received</button>
            </div>
          </>}
        </div>)}
      </div>}
      {message && <p role="status" className="my-3 text-sm font-semibold text-gray-700">{message}</p>}
    </div>
  );
}
