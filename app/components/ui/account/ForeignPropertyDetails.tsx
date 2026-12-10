'use client';

import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { buildClientPayload } from '@/client/fraud/clientData';

type Property = { propertyId: string; propertyName: string; countryCode: string; endDate?: string; endReason?: string };
type Attempt = {
  attemptId: string; taxYear: string; payload: { propertyName: string; countryCode: string; endDate?: string; endReason?: string };
  outcome: 'pending' | 'succeeded' | 'failed' | 'unknown'; propertyId: string | null;
  reconciliationDecision: 'received' | 'not-received' | null; reconciliationNote: string | null;
  createdAt?: string; hmrcStatus?: number | null;
};

function currentTaxYear() {
  const now = new Date();
  const year = now.getUTCFullYear() - (now.getUTCMonth() < 3 || (now.getUTCMonth() === 3 && now.getUTCDate() < 6) ? 1 : 0);
  return `${year}-${String(year + 1).slice(-2)}`;
}

export default function ForeignPropertyDetails({ nino, businessId }: { nino: string; businessId: string }) {
  const [taxYear, setTaxYear] = useState(currentTaxYear);
  const [properties, setProperties] = useState<Property[]>();
  const [propertyName, setPropertyName] = useState('');
  const [countryCode, setCountryCode] = useState('');
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  const [listChecked, setListChecked] = useState(false);
  const [confirmed, setConfirmed] = useState(false);
  const [note, setNote] = useState('');
  const [attempts, setAttempts] = useState<Attempt[]>();
  const [historyError, setHistoryError] = useState('');
  const [historyBusy, setHistoryBusy] = useState(true);

  const refreshHistory = useCallback(async () => {
    setHistoryBusy(true);
    setHistoryError('');
    try {
      const response = await fetch(`/api/hmrc/userRestrictedAuth/foreignPropertyDetails?businessId=${encodeURIComponent(businessId)}`, { cache: 'no-store' });
      const result = await response.json();
      if (!response.ok || !Array.isArray(result.attempts)) throw new Error('Unable to load creation history. Creating is disabled until history is available.');
      setAttempts(result.attempts);
    } catch {
      setAttempts(undefined);
      setHistoryError('Unable to load creation history. Creating is disabled until history is available.');
    } finally { setHistoryBusy(false); }
  }, [businessId]);

  useEffect(() => { void refreshHistory(); }, [refreshHistory]);
  const unresolved = attempts?.find((attempt) => (attempt.outcome === 'pending' || attempt.outcome === 'unknown') && !attempt.reconciliationDecision);

  async function load() {
    setBusy(true);
    setMessage('');
    setProperties(undefined);
    setListChecked(false);
    setConfirmed(false);
    try {
      const clientData = await buildClientPayload();
      const response = await fetch('/api/hmrc/userRestrictedAuth/foreignPropertyDetails', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'retrieve', nino, businessId, taxYear, clientData }),
      });
      const result = await response.json();
      if (!response.ok) {
        if (response.status === 404 && result.details?.code === 'MATCHING_RESOURCE_NOT_FOUND') {
          setProperties([]);
          setListChecked(true);
          return;
        }
        throw new Error(typeof result.error === 'string' ? result.error : 'Unable to retrieve foreign properties.');
      }
      setProperties(result.foreignPropertyDetails);
      setListChecked(true);
    } catch (error) {
      setMessage(error instanceof Error ? error.message : 'Unable to retrieve foreign properties.');
    } finally {
      setBusy(false);
    }
  }

  async function create(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy || historyBusy || !attempts || unresolved) return;
    setBusy(true);
    setMessage('');
    let sent = false;
    try {
      const clientData = await buildClientPayload();
      sent = true;
      const response = await fetch('/api/hmrc/userRestrictedAuth/foreignPropertyDetails', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'create', nino, businessId, taxYear, clientData, attemptId: crypto.randomUUID(), property: { propertyName, countryCode } }),
      });
      const result = await response.json();
      if (!response.ok) {
        if (result.outcome === 'unknown' || response.status === 408 || response.status >= 500) {
          setListChecked(false); setConfirmed(false);
          setMessage('The property creation outcome is unknown. Retrieve the property list and check independent evidence before retrying.');
        } else if (result.details?.code === 'RULE_DUPLICATE_PROPERTY_NAME') {
          setMessage('HMRC reports a property with this name and country already exists. Retrieve the list and check it before creating another.');
        } else {
          setMessage(typeof result.error === 'string' ? result.error : 'Unable to create the property.');
        }
        return;
      }
      if (typeof result.propertyId !== 'string') throw new Error('Unexpected response');
      setMessage(`HMRC Sandbox created property ID ${result.propertyId}. Reload the list before importing records.`);
      setPropertyName('');
      setCountryCode('');
      setProperties(undefined);
      setListChecked(false);
      setConfirmed(false);
    } catch (error) {
      if (sent) {
        setListChecked(false); setConfirmed(false);
        setMessage('The property creation outcome is unknown. Retrieve the property list and check independent evidence before retrying.');
      } else {
        setMessage(error instanceof Error ? error.message : 'Unable to prepare the request.');
      }
    } finally {
      if (sent) await refreshHistory();
      setBusy(false);
    }
  }

  async function reconcile(decision: 'received' | 'not-received') {
    if (!unresolved || busy || !listChecked || taxYear !== unresolved.taxYear || !confirmed || !note.trim()) return;
    setBusy(true);
    setMessage('');
    try {
      const response = await fetch('/api/hmrc/userRestrictedAuth/foreignPropertyDetails', {
        method: 'PATCH', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ businessId, attemptId: unresolved.attemptId, decision, note, confirmed: true }),
      });
      const result = await response.json();
      if (!response.ok) throw new Error(typeof result.error === 'string' ? result.error : 'Unable to record your decision.');
      setMessage('Your decision was recorded as an assertion, not HMRC confirmation. Review the property list before proceeding.');
      setNote(''); setConfirmed(false); setListChecked(false);
    } catch (error) {
      setMessage(error instanceof Error ? error.message : 'Unable to record your decision.');
    } finally {
      await refreshHistory();
      setBusy(false);
    }
  }

  return (
    <div className="border-2 border-blue-400 bg-linear-to-tr from-gray-200 to-40% to-gray-50 shadow-2xl rounded-2xl p-4 mt-6 flex flex-col">
      <h3 className="font-extrabold text-2xl text-center">Foreign properties — HMRC Sandbox</h3>
      <p className="my-3 text-sm text-gray-600">
        From 2026–27, each foreign property needs an HMRC property ID. Retrieve or create the property before using its ID in records.
      </p>
      <label className="flex flex-col gap-1 text-sm font-semibold text-gray-700">
        Tax year
        <input disabled={busy} value={taxYear} onChange={(event) => { setTaxYear(event.target.value); setProperties(undefined); setListChecked(false); setConfirmed(false); setMessage(''); }} placeholder="2026-27" className="rounded-lg border border-gray-300 bg-white px-3 py-2" />
      </label>
      <button type="button" disabled={busy} onClick={load} className="mt-4 w-fit rounded-lg bg-linear-to-tr from-blue-700 to-blue-400 px-4 py-2 font-semibold text-white shadow-sm hover:to-blue-500 disabled:cursor-not-allowed disabled:opacity-50">
        Retrieve properties
      </button>
      {properties && (properties.length === 0 ? <p className="my-3 text-sm text-gray-700">No properties found for this year.</p> : (
        <ul className="my-3 text-sm text-gray-700">
          {properties.map((property) => <li key={property.propertyId}>{property.propertyName} — {property.countryCode} — {property.propertyId}{property.endDate && ` — ended ${property.endDate} (${property.endReason})`}</li>)}
        </ul>
      ))}
      <h4 className="mt-4 text-sm font-semibold text-gray-700">Creation history — HMRC Sandbox</h4>
      {historyBusy && <p className="my-3 text-sm text-gray-700">Loading creation history…</p>}
      {historyError && <p role="alert" className="my-3 text-sm font-semibold text-gray-700">{historyError}</p>}
      <button type="button" disabled={busy || historyBusy} onClick={() => void refreshHistory()} className="mt-4 w-fit rounded-lg bg-linear-to-tr from-blue-700 to-blue-400 px-4 py-2 font-semibold text-white shadow-sm hover:to-blue-500 disabled:cursor-not-allowed disabled:opacity-50">Refresh creation history</button>
      {attempts && <ul className="my-3 text-sm text-gray-700">
        {attempts.map((attempt) => <li key={attempt.attemptId}>
          {attempt.taxYear} — {attempt.payload.propertyName} — {attempt.payload.countryCode} — {attempt.outcome}
          {attempt.payload.endDate && ` — end date ${attempt.payload.endDate} (${attempt.payload.endReason})`}
          {attempt.createdAt && ` — ${attempt.createdAt}`}
          {` — attempt ${attempt.attemptId}`}
          {attempt.hmrcStatus && ` — HMRC status ${attempt.hmrcStatus}`}
          {attempt.propertyId && ` — property ID ${attempt.propertyId}`}
          {attempt.reconciliationDecision && ` — your assertion: ${attempt.reconciliationDecision} (${attempt.reconciliationNote})`}
        </li>)}
      </ul>}
      {unresolved && <div className="mt-4 flex flex-col gap-3">
        <p className="text-sm text-gray-700">An unresolved {unresolved.taxYear} creation blocks all years. Retrieve that year’s list and check independent evidence. Matching details alone do not prove which attempt created a property. Pending attempts cannot be reconciled for at least two minutes.</p>
        <label className="flex flex-col gap-1 text-sm font-semibold text-gray-700">
          Explain the evidence checked
          <textarea maxLength={500} disabled={busy} value={note} onChange={(event) => setNote(event.target.value)} className="rounded-lg border border-gray-300 bg-white px-3 py-2" />
        </label>
        <p className="text-sm text-gray-700">Do not include National Insurance numbers, passwords or tokens in your explanation.</p>
        <label className="flex items-start gap-2 text-sm text-gray-700"><input type="checkbox" disabled={busy || !listChecked || taxYear !== unresolved.taxYear} checked={confirmed} onChange={(event) => setConfirmed(event.target.checked)} />I checked the HMRC list and independent evidence. Matching details alone do not prove which attempt created a property.</label>
        <p className="text-sm text-gray-700">Record your conclusion only when confident. This is your assertion, not HMRC confirmation.</p>
        <button type="button" disabled={busy || !listChecked || taxYear !== unresolved.taxYear || !confirmed || !note.trim()} onClick={() => void reconcile('received')} className="w-fit rounded-lg bg-linear-to-tr from-blue-700 to-blue-400 px-4 py-2 font-semibold text-white shadow-sm hover:to-blue-500 disabled:cursor-not-allowed disabled:opacity-50">Record as received</button>
        <button type="button" disabled={busy || !listChecked || taxYear !== unresolved.taxYear || !confirmed || !note.trim()} onClick={() => void reconcile('not-received')} className="w-fit rounded-lg bg-linear-to-tr from-blue-700 to-blue-400 px-4 py-2 font-semibold text-white shadow-sm hover:to-blue-500 disabled:cursor-not-allowed disabled:opacity-50">Record as not received</button>
      </div>}
      <form onSubmit={create} className="mt-4 flex flex-col gap-3">
        <label className="flex flex-col gap-1 text-sm font-semibold text-gray-700">
          Property name
          <input required disabled={busy} maxLength={105} value={propertyName} onChange={(event) => setPropertyName(event.target.value)} className="rounded-lg border border-gray-300 bg-white px-3 py-2" />
        </label>
        <label className="flex flex-col gap-1 text-sm font-semibold text-gray-700">
          Country code (ISO alpha-3)
          <input required disabled={busy} pattern="[A-Z]{3}" maxLength={3} value={countryCode} onChange={(event) => setCountryCode(event.target.value)} className="rounded-lg border border-gray-300 bg-white px-3 py-2" />
        </label>
        <button type="submit" disabled={busy || historyBusy || !attempts || !!unresolved || !propertyName.trim() || !/^[A-Z]{3}$/.test(countryCode)} className="w-fit rounded-lg bg-linear-to-tr from-blue-700 to-blue-400 px-4 py-2 font-semibold text-white shadow-sm hover:to-blue-500 disabled:cursor-not-allowed disabled:opacity-50">
          Create property in HMRC Sandbox
        </button>
      </form>
      {message && <p role="status" className="my-3 text-sm font-semibold text-gray-700">{message}</p>}
    </div>
  );
}
