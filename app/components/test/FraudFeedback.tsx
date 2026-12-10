'use client';

import { useState } from 'react';
import { HMRC_FEEDBACK_APIS, type HmrcFeedbackApi } from '@/lib/hmrcFeedbackApis';

export default function FraudFeedback() {
  const [api, setApi] = useState<HmrcFeedbackApi>(HMRC_FEEDBACK_APIS[0]);
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<string>();
  const [error, setError] = useState<string>();

  async function getFeedback() {
    setBusy(true);
    setResult(undefined);
    setError(undefined);
    try {
      const response = await fetch('/api/hmrc/fraud/feedback', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ api }),
        cache: 'no-store',
      });
      if (!response.ok) {
        setError(`Unable to retrieve Sandbox feedback (HTTP ${response.status}).`);
        return;
      }
      setResult(`API: ${api}\n${JSON.stringify(await response.json(), null, 2)}`);
    } catch {
      setError('Unable to retrieve Sandbox feedback.');
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="w-full max-w-4xl rounded-xl border border-slate-300 bg-white p-6 shadow">
      <h3 className="text-xl font-bold">Value-free Sandbox feedback</h3>
      <p className="mt-1 text-sm">Shows fixed endpoint labels and error or warning status metadata, not header values or HMRC messages. Feedback covers the latest request per endpoint for the application; later traffic can replace it. A successful response does not establish compliance.</p>
      <label className="mt-4 flex flex-col gap-1 text-sm font-semibold">HMRC API
        <select value={api} disabled={busy} onChange={(event) => { setApi(event.target.value as HmrcFeedbackApi); setResult(undefined); setError(undefined); }} className="rounded-lg border border-gray-300 bg-white px-3 py-2">
          {HMRC_FEEDBACK_APIS.map((name) => <option value={name} key={name}>{name}</option>)}
        </select>
      </label>
      <button type="button" onClick={getFeedback} disabled={busy} className="mt-4 bg-linear-to-tr from-amber-700 to-amber-200 to-80% hover:to-100% disabled:cursor-wait disabled:opacity-60 text-white p-3 rounded-full cursor-pointer">
        {busy ? 'Retrieving feedback...' : 'Get value-free feedback'}
      </button>
      {error && <p role="alert" className="mt-3 text-red-700">{error}</p>}
      {result && <pre role="status" className="mt-4 w-full whitespace-pre-wrap break-all rounded-lg bg-slate-100 p-4 text-sm">{result}</pre>}
    </section>
  );
}
