'use client';

import { useEffect, useState } from 'react';
import { buildClientPayload } from '@/client/fraud/clientData';

type LossesProps = { nino: string; businessId: string; taxYear: string };
type HistoryItem = { submissionId: string; operation: 'put' | 'delete'; payload: unknown; outcome: string; hmrcStatus: number | null; correlationId: string | null; createdAt: string };

const inputClass = 'rounded-lg border border-gray-300 bg-white px-3 py-2';
const buttonClass = 'rounded-lg border border-blue-500 px-3 py-2 text-sm font-semibold text-blue-800 hover:bg-blue-50';

export default function Losses({ nino, businessId, taxYear }: LossesProps) {
  const [retrieved, setRetrieved] = useState<Record<string, unknown>>();
  const [history, setHistory] = useState<HistoryItem[]>([]);
  const [busy, setBusy] = useState(false);
  const [confirm, setConfirm] = useState(false);
  const [removeConfirm, setRemoveConfirm] = useState(false);
  const [removeChecked, setRemoveChecked] = useState(false);
  const [message, setMessage] = useState('');
  const [broughtForward, setBroughtForward] = useState('');
  const [carryCurrent, setCarryCurrent] = useState('');
  const [carryPrevious, setCarryPrevious] = useState('');
  const [carrySideways, setCarrySideways] = useState('');
  const [carryBackPrevious, setCarryBackPrevious] = useState('');
  const [carryBackEarly, setCarryBackEarly] = useState('');
  const [terminalLosses, setTerminalLosses] = useState('');
  const [preference, setPreference] = useState<'carry-sideways' | 'carry-back' | ''>('');

  async function loadHistory() {
    try {
      const response = await fetch(`/api/hmrc/userRestrictedAuth/losses?${new URLSearchParams({ nino, businessId, taxYear, history: 'true' })}`);
      const body = await response.json();
      if (!response.ok) throw new Error(body.error || 'Unable to load losses history.');
      setHistory(body.submissions);
    } catch (error) {
      setMessage(error instanceof Error ? error.message : 'Unable to load losses history.');
    }
  }

  async function retrieve() {
    setBusy(true); setMessage('');
    try {
      const clientData = await buildClientPayload();
      const response = await fetch('/api/hmrc/userRestrictedAuth/losses', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'retrieve', nino, businessId, taxYear, clientData }),
      });
      const body = await response.json();
      if (!response.ok) throw new Error(body.error || 'Unable to retrieve losses.');
      setRetrieved(body.losses || undefined);
      await loadHistory();
    } catch (error) {
      setMessage(error instanceof Error ? error.message : 'Unable to retrieve losses.');
    } finally { setBusy(false); }
  }

  useEffect(() => { void retrieve(); }, [nino, businessId, taxYear]);

  function amount(value: string): number | undefined {
    if (value.trim() === '') return undefined;
    const number = Number(value);
    return Number.isFinite(number) ? number : undefined;
  }

  function buildPayload() {
    const claims: Record<string, unknown> = {};
    if (carryBackPrevious !== '' || carryBackEarly !== '' || terminalLosses !== '') {
      claims.carryBack = {
        ...(carryBackPrevious !== '' && { previousYearGeneralIncome: amount(carryBackPrevious) }),
        ...(carryBackEarly !== '' && { earlyYearLosses: amount(carryBackEarly) }),
        ...(terminalLosses !== '' && { terminalLosses: amount(terminalLosses) }),
      };
    }
    if (carrySideways !== '') claims.carrySideways = { currentYearGeneralIncome: amount(carrySideways) };
    if (preference) claims.preferenceOrder = { applyFirst: preference };
    if (carryCurrent !== '' || carryPrevious !== '') {
      claims.carryForward = {
        ...(carryCurrent !== '' && { currentYearLosses: amount(carryCurrent) }),
        ...(carryPrevious !== '' && { previousYearsLosses: amount(carryPrevious) }),
      };
    }
    const payload: Record<string, unknown> = {};
    if (Object.keys(claims).length) payload.claims = claims;
    if (broughtForward !== '') payload.losses = { broughtForwardLosses: amount(broughtForward) };
    return payload;
  }

  async function submit() {
    if (!confirm || busy) return;
    setBusy(true); setMessage('');
    const submissionId = crypto.randomUUID();
    try {
      const payload = buildPayload();
      const clientData = await buildClientPayload();
      const response = await fetch('/api/hmrc/userRestrictedAuth/losses', {
        method: 'PUT', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ submissionId, nino, businessId, taxYear, losses: payload, confirm: true, clientData }),
      });
      const body = await response.json();
      if (!response.ok) throw new Error(body.error || 'Check HMRC before retrying.');
      setMessage(`HMRC Sandbox received the losses and claims update. Reference: ${submissionId}`);
      setConfirm(false);
      await retrieve();
    } catch (error) {
      setMessage(`${error instanceof Error ? error.message : 'Check HMRC before retrying.'} Reference: ${submissionId}`);
    } finally { setBusy(false); }
  }

  async function remove() {
    if (!removeChecked || busy) return;
    setBusy(true); setMessage('');
    const submissionId = crypto.randomUUID();
    try {
      const clientData = await buildClientPayload();
      const response = await fetch('/api/hmrc/userRestrictedAuth/losses', {
        method: 'DELETE', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ submissionId, nino, businessId, taxYear, confirm: true, clientData }),
      });
      const body = await response.json();
      if (!response.ok) throw new Error(body.error || 'Check HMRC before retrying.');
      setMessage(`HMRC Sandbox removal completed. Reference: ${submissionId}`);
      setRemoveConfirm(false); setRemoveChecked(false); setRetrieved(undefined);
      await loadHistory();
    } catch (error) {
      setMessage(`${error instanceof Error ? error.message : 'Check HMRC before retrying.'} Reference: ${submissionId}`);
    } finally { setBusy(false); }
  }

  return (
    <fieldset disabled={busy} className="mt-6 rounded-lg border border-blue-300 bg-white/60 p-4">
      <legend className="px-2 text-xl font-bold text-gray-900">Losses — HMRC Sandbox</legend>
      <p className="my-3 text-sm text-gray-700">Business: <strong>{businessId}</strong>; tax year: <strong>{taxYear}</strong>. These choices describe losses and claims for this business only and are not a tax calculation or final declaration.</p>
      <p className="my-3 text-sm text-gray-700">The API can be used only after the tax year has ended. Carry-forward applies losses to later profits; carry-sideways sets current-year losses against current-year general income; carry-back and earlier-year losses apply to earlier income; terminal losses can apply to three previous years as HMRC rules permit. Preference order is needed when both sideways and back claims are submitted. HMRC validates eligibility, amendment windows and the resulting liability.</p>

      {retrieved && <div className="my-3 rounded-lg border border-sky-200 bg-sky-50 p-3 text-sm"><strong>Retrieved HMRC claim:</strong><pre className="mt-2 whitespace-pre-wrap">{JSON.stringify(retrieved, null, 2)}</pre></div>}

      <div className="grid gap-3 md:grid-cols-2">
        <label className="flex flex-col gap-1 text-sm font-semibold text-gray-700">Brought-forward losses to apply now (GBP)<input type="number" min="0" step="0.01" value={broughtForward} onChange={(event) => { setBroughtForward(event.target.value); setConfirm(false); }} className={inputClass} /></label>
        <label className="flex flex-col gap-1 text-sm font-semibold text-gray-700">Current-year losses to carry forward (GBP)<input type="number" min="0" step="0.01" value={carryCurrent} onChange={(event) => setCarryCurrent(event.target.value)} className={inputClass} /></label>
        <label className="flex flex-col gap-1 text-sm font-semibold text-gray-700">Previous-years losses to carry forward (GBP)<input type="number" min="0" step="0.01" value={carryPrevious} onChange={(event) => setCarryPrevious(event.target.value)} className={inputClass} /></label>
        <label className="flex flex-col gap-1 text-sm font-semibold text-gray-700">Set off against current-year general income (GBP)<input type="number" min="0" step="0.01" value={carrySideways} onChange={(event) => setCarrySideways(event.target.value)} className={inputClass} /></label>
        <label className="flex flex-col gap-1 text-sm font-semibold text-gray-700">Carry back against previous-year general income (GBP)<input type="number" min="0" step="0.01" value={carryBackPrevious} onChange={(event) => setCarryBackPrevious(event.target.value)} className={inputClass} /></label>
        <label className="flex flex-col gap-1 text-sm font-semibold text-gray-700">Earlier-year losses (GBP)<input type="number" min="0" step="0.01" value={carryBackEarly} onChange={(event) => setCarryBackEarly(event.target.value)} className={inputClass} /></label>
        <label className="flex flex-col gap-1 text-sm font-semibold text-gray-700">Terminal losses (GBP)<input type="number" min="0" step="0.01" value={terminalLosses} onChange={(event) => setTerminalLosses(event.target.value)} className={inputClass} /></label>
        <label className="flex flex-col gap-1 text-sm font-semibold text-gray-700">Apply first when sideways and back are both claimed<select value={preference} onChange={(event) => setPreference(event.target.value as '' | 'carry-sideways' | 'carry-back')} className={inputClass}><option value="">No preference</option><option value="carry-sideways">Carry sideways</option><option value="carry-back">Carry back</option></select></label>
      </div>
      <p className="mt-3 text-sm text-gray-700">Review effect: each entered amount is sent exactly in GBP to HMRC for this business and year. Terminal losses apply from the latest previous year first, as described by HMRC. No effect is calculated locally.</p>
      <label className="mt-3 flex items-start gap-2 text-sm text-gray-700"><input type="checkbox" checked={confirm} onChange={(event) => setConfirm(event.target.checked)} className="mt-1" />I confirm the business, tax year, amounts and effects above.</label>
      <div className="mt-3 flex flex-wrap gap-2">
        <button type="button" onClick={() => void submit()} disabled={!confirm || busy} className={buttonClass}>Create or amend in Sandbox</button>
        <button type="button" onClick={() => void retrieve()} disabled={busy} className={buttonClass}>Retrieve from Sandbox</button>
        <button type="button" onClick={() => { setRemoveConfirm(true); setRemoveChecked(false); }} disabled={busy} className={buttonClass}>Remove losses and claims</button>
      </div>
      {removeConfirm && <div className="mt-3 rounded-lg border border-red-300 p-3"><p className="text-sm text-red-900">Remove all losses and claims for this business and tax year in HMRC Sandbox?</p><label className="mt-2 flex items-start gap-2 text-sm text-gray-700"><input type="checkbox" checked={removeChecked} onChange={(event) => setRemoveChecked(event.target.checked)} />I confirm removal.</label><button type="button" onClick={() => void remove()} disabled={!removeChecked || busy} className="mt-2 rounded-lg border border-red-600 px-3 py-2 text-sm font-semibold text-red-800">Confirm removal</button></div>}
      {message && <p role="status" className="mt-3 text-sm font-semibold text-gray-800">{message}</p>}

      <h3 className="mt-6 text-lg font-bold text-gray-900">Loss submission history</h3>
      {history.length === 0 ? <p className="mt-2 text-sm text-gray-700">No local Sandbox attempt history loaded.</p> : (
        <ul className="mt-2 space-y-2">{history.map((item) => <li key={item.submissionId} className="rounded-lg border border-sky-100 p-3 text-sm">
          <p><strong>{item.operation === 'put' ? 'Create/amend' : 'Remove'}</strong> — {item.outcome}; reference {item.submissionId}; {item.createdAt}</p>
          {item.hmrcStatus !== null && <p>HMRC status {item.hmrcStatus}{item.correlationId ? `; correlation ${item.correlationId}` : ''}</p>}
          {typeof item.payload === 'object' && item.payload !== null && <pre className="mt-1 whitespace-pre-wrap">{JSON.stringify(item.payload, null, 2)}</pre>}
        </li>)}</ul>
      )}
      <button type="button" onClick={() => void loadHistory()} disabled={busy} className={`${buttonClass} mt-3`}>Refresh history</button>
    </fieldset>
  );
}
