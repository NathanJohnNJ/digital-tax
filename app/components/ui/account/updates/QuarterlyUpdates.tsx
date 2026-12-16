'use client';

import { useEffect, useRef, useState, type FormEvent, type SyntheticEvent } from 'react';
import { useRouter } from 'next/navigation';
import { buildClientPayload } from '@/client/fraud/clientData';
import IndividualTaxCalculation from '@/app/components/ui/account/IndividualTaxCalculation';
import SelfAssessmentTaxCalculations from '@/app/components/ui/account/SelfAssessmentTaxCalculations';
import {
  incomeTransferStorageKey,
  parseQuarterlyIncomeTransfer,
} from '@/app/components/ui/account/incomeTransfer';
import { allowableConsolidatedExpenses } from './consolidatedExpenses';
import { supportsNegativeSelfEmploymentExpense } from '@/lib/selfEmploymentExpenseBounds';

type QuarterlyUpdatesProps = {
  nino?: string;
  businessId?: string;
  startDate?: string;
  endDate?: string;
  selectedTaxYear?: string;
  incomeTransfer?: boolean;
};

type IncomeField = 'turnover' | 'other' | 'taxTakenOffTradingIncome';
type ExpenseField =
  | 'costOfGoods'
  | 'paymentsToSubcontractors'
  | 'wagesAndStaffCosts'
  | 'carVanTravelExpenses'
  | 'premisesRunningCosts'
  | 'maintenanceCosts'
  | 'adminCosts'
  | 'businessEntertainmentCosts'
  | 'advertisingCosts'
  | 'interestOnBankOtherLoans'
  | 'financeCharges'
  | 'irrecoverableDebts'
  | 'professionalFees'
  | 'depreciation'
  | 'otherExpenses';
type DisallowableExpenseField = `${ExpenseField}Disallowable`;

type RecordPreview = {
  selectedBusinessId: string;
  fromDate: string;
  toDate: string;
  totals: { recordType: string; category: string; recordCount: string; amountGbp: string }[];
  records?: { id: string; version: number; date: string; recordType: string; category: string; amountGbp: string; description: string }[];
  fingerprint?: string;
  mappingError?: string;
  cumulativePayload?: unknown;
  adjustments?: AdjustmentDraft[];
};
type AdjustmentDraft = { section: 'income' | 'expense' | 'disallowable'; category: string; amount: string; explanation: string };
type RecordSubmission = {
  submissionId: string;
  fromDate: string;
  toDate: string;
  outcome: 'pending' | 'unknown' | 'failed' | 'succeeded';
  reconciliation: { decision: string; note: string } | null;
  payload: Record<string, unknown>;
  quarterlyAdjustments?: AdjustmentDraft[];
};

const expenseFields: { name: ExpenseField; label: string }[] = [
  { name: 'costOfGoods', label: 'Cost of goods' },
  { name: 'paymentsToSubcontractors', label: 'Payments to subcontractors' },
  { name: 'wagesAndStaffCosts', label: 'Wages and staff costs' },
  { name: 'carVanTravelExpenses', label: 'Car, van and travel expenses' },
  { name: 'premisesRunningCosts', label: 'Premises running costs' },
  { name: 'maintenanceCosts', label: 'Maintenance costs' },
  { name: 'adminCosts', label: 'Administrative costs' },
  { name: 'businessEntertainmentCosts', label: 'Business entertainment' },
  { name: 'advertisingCosts', label: 'Advertising' },
  { name: 'interestOnBankOtherLoans', label: 'Interest on loans' },
  { name: 'financeCharges', label: 'Finance charges' },
  { name: 'irrecoverableDebts', label: 'Irrecoverable debts' },
  { name: 'professionalFees', label: 'Professional fees' },
  { name: 'depreciation', label: 'Depreciation' },
  { name: 'otherExpenses', label: 'Other expenses' },
];

function isIsoDate(value?: string): value is string {
  if (!value || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const date = new Date(`${value}T00:00:00Z`);
  return !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === value;
}

function getTaxYear(endDate: string) {
  const [year, month, day] = endDate.split('-').map(Number);
  const startYear = month > 4 || (month === 4 && day >= 6) ? year : year - 1;
  return `${startYear}-${String(startYear + 1).slice(-2)}`;
}

function getTaxYearStartDate(taxYear: string) {
  return `${taxYear.slice(0, 4)}-04-06`;
}

function displayDate(value: string) {
  return new Intl.DateTimeFormat('en-GB', {
    day: 'numeric',
    month: 'long',
    year: 'numeric',
    timeZone: 'UTC',
  }).format(new Date(`${value}T00:00:00Z`));
}

function pounds(value: number) {
  return new Intl.NumberFormat('en-GB', { style: 'currency', currency: 'GBP' }).format(value);
}

function MoneyInput({
  label,
  value,
  onChange,
  disabled,
  allowNegative = false,
}: {
  label: string;
  value: string;
  onChange?: (value: string) => void;
  disabled?: boolean;
  allowNegative?: boolean;
}) {
  const id = `amount-${label.toLowerCase().replace(/[^a-z0-9]+/g, '-')}`;

  return (
    <label htmlFor={id} className="flex flex-col gap-1 text-sm font-semibold text-gray-700">
      {label}
      <span className="flex items-center rounded-lg border border-gray-300 bg-white px-3 focus-within:border-blue-500 focus-within:ring-2 focus-within:ring-blue-100">
        <span className="text-gray-500">£</span>
        <input
          id={id}
          type="number"
          min={allowNegative ? undefined : '0'}
          step="0.01"
          value={value}
          onChange={onChange?(event) => onChange(event.target.value):undefined}
          disabled={disabled?true:false}
          className="number-no-spinner w-full bg-transparent py-2 pl-2 text-right font-normal text-gray-900 outline-none"
        />
      </span>
    </label>
  );
}

export default function QuarterlyUpdates({ nino, businessId, startDate, endDate, selectedTaxYear, incomeTransfer = false }: QuarterlyUpdatesProps) {
  const { replace } = useRouter();
  const incomeTransferRead = useRef(false);
  const reviewRevision = useRef(0);
  const recordSubmissionId = useRef<string | undefined>(undefined);
  const [income, setIncome] = useState<Record<IncomeField, string>>({
    turnover: '0.00',
    other: '0.00',
    taxTakenOffTradingIncome: '0.00',
  });
  const [expenseMode, setExpenseMode] = useState<'consolidated' | 'itemised'>('consolidated');
  const [consolidatedExpenses, setConsolidatedExpenses] = useState('0.00');
  const [consolidatedDisallowableExpenses, setConsolidatedDisallowableExpenses] = useState('0.00');
  const [expenses, setExpenses] = useState<Record<ExpenseField, string>>(
    Object.fromEntries(expenseFields.map(({ name }) => [name, '0.00'])) as Record<ExpenseField, string>,
  );
  const [disallowableExpenses, setDisallowableExpenses] = useState<Record<DisallowableExpenseField, string>>(
    Object.fromEntries(expenseFields.map(({ name }) => [`${name}Disallowable`, '0.00'])) as Record<DisallowableExpenseField, string>,
  );
  const [showDisallowableExpenses, setShowDisallowableExpenses] = useState(false);
  const [incomeTransferApplied, setIncomeTransferApplied] = useState(false);
  const [confirmedThreshold, setConfirmedThreshold] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [message, setMessage] = useState<{ kind: 'success' | 'error'; text: string }>();
  const [recordPreview, setRecordPreview] = useState<RecordPreview>();
  const [previewError, setPreviewError] = useState<string>();
  const [previewLoading, setPreviewLoading] = useState(false);
  const [confirmRecordSubmission, setConfirmRecordSubmission] = useState(false);
  const [recordSubmissions, setRecordSubmissions] = useState<{ businessId: string; taxYear: string; submissions: RecordSubmission[] }>();
  const [hmrcHistory, setHmrcHistory] = useState<{ nino: string; businessId: string; taxYear: string; updates: unknown }>();
  const [historyLoading, setHistoryLoading] = useState(false);
  const [reconcileId, setReconcileId] = useState<string>();
  const [reconcileDecision, setReconcileDecision] = useState<'received' | 'not-received' | ''>('');
  const [reconcileNote, setReconcileNote] = useState('');
  const [rangeStart, setRangeStart] = useState<string>();
  const [adjustments, setAdjustments] = useState<AdjustmentDraft[]>([]);
  const [reviewedAdjustments, setReviewedAdjustments] = useState<AdjustmentDraft[]>([]);

  const validPeriod = isIsoDate(startDate) && isIsoDate(endDate) && startDate <= endDate;
  const validIdentity = Boolean(nino && businessId);
  const taxYear = validPeriod ? selectedTaxYear ?? getTaxYear(endDate) : undefined;
  const isCumulative = Boolean(taxYear && Number(taxYear.slice(0, 4)) >= 2025);
  const startYear = taxYear ? Number(taxYear.slice(0, 4)) : 0;
  const signedConsolidated = supportsNegativeSelfEmploymentExpense(startYear, 'consolidatedExpenses');
  const supportsTaxTakenOffTradingIncome = Boolean(taxYear && Number(taxYear.slice(0, 4)) >= 2023);
  const expenseTotal = expenseMode === 'consolidated'
    ? Number(consolidatedExpenses) || 0
    : Object.values(expenses).reduce((total, amount) => total + (Number(amount) || 0), 0);
  const disallowableExpensesTotal = expenseMode === 'consolidated'
    ? Number(consolidatedDisallowableExpenses) || 0
    : Object.values(disallowableExpenses).reduce((total, amount) => total + (Number(amount) || 0), 0);
  const allowableConsolidated = allowableConsolidatedExpenses(consolidatedExpenses, consolidatedDisallowableExpenses, signedConsolidated);
  const incomeTotal = (Number(income.turnover) || 0) + (Number(income.other) || 0);
  // The legacy calculator remains visible, but its free-form totals cannot be submitted.
  const canSubmit = false;
  const fromDate = rangeStart ?? (isCumulative && taxYear ? getTaxYearStartDate(taxYear) : startDate);
  const netProfit = incomeTotal - expenseTotal;

  useEffect(() => {
    reviewRevision.current += 1;
    setRangeStart(undefined);
    setAdjustments([]);
    setReviewedAdjustments([]);
    setRecordPreview(undefined);
    setConfirmRecordSubmission(false);
  }, [nino, businessId, startDate, endDate, selectedTaxYear]);

  useEffect(() => {
    if (!incomeTransfer || incomeTransferRead.current) return;
    incomeTransferRead.current = true;

    let raw: string | null;
    try {
      raw = window.sessionStorage.getItem(incomeTransferStorageKey);
      window.sessionStorage.removeItem(incomeTransferStorageKey);
    } catch {
      setMessage({ kind: 'error', text: 'The prepared income figures could not be read from browser storage.' });
      return;
    }

    if (!raw) {
      setMessage({ kind: 'error', text: 'The prepared income figures were not found. Return to the income page and try again.' });
      return;
    }

    const transfer = parseQuarterlyIncomeTransfer(raw);
    if (!transfer) {
      setMessage({ kind: 'error', text: 'The prepared income figures were invalid. Return to the income page and try again.' });
      return;
    }

    setIncome(transfer.income);
    setExpenseMode(transfer.mode);
    setConsolidatedExpenses(transfer.consolidatedExpenses);
    setConsolidatedDisallowableExpenses(transfer.consolidatedDisallowableExpenses);
    setExpenses(transfer.expenses);
    setDisallowableExpenses(transfer.disallowableExpenses);
    setShowDisallowableExpenses(transfer.mode === 'itemised');
    setIncomeTransferApplied(true);

    const query = new URLSearchParams(window.location.search);
    query.delete('incomeTransfer');
    replace(`/account/quarterly${query.size > 0 ? `?${query.toString()}` : ''}`);
  }, [incomeTransfer, replace]);

  function updateIncome(field: IncomeField, value: string) {
    setIncome((current) => ({ ...current, [field]: value }));
  }

  function updateExpense(field: ExpenseField, value: string) {
    setExpenses((current) => ({ ...current, [field]: value }));
  }

  async function reviewRecords() {
    if (!businessId || !startDate || !endDate || !taxYear) return;
    setPreviewLoading(true);
    setPreviewError(undefined);
    setRecordPreview(undefined);
    setConfirmRecordSubmission(false);
    const revision = ++reviewRevision.current;
    try {
      const response = await fetch('/api/records/quarterly-preview', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ businessId, businessType: 'self-employment', taxYear, fromDate, toDate: endDate, adjustments }),
      });
      const result = await response.json();
      if (!response.ok) throw new Error(typeof result.error === 'string' ? result.error : 'Unable to review digital records.');
      if (revision !== reviewRevision.current) return;
      recordSubmissionId.current = crypto.randomUUID();
      setRecordPreview({ ...result, selectedBusinessId: businessId });
      setReviewedAdjustments(result.adjustments ?? []);
    } catch (error) {
      if (revision === reviewRevision.current) setPreviewError(error instanceof Error ? error.message : 'Unable to review digital records.');
    } finally {
      setPreviewLoading(false);
    }
  }

  async function submitRecords() {
    if (!recordPreview?.fingerprint || !confirmRecordSubmission || !nino || !businessId || !taxYear
      || recordPreview.selectedBusinessId !== businessId || !startDate || !endDate
      || recordPreview.fromDate !== fromDate
      || recordPreview.toDate !== endDate || submitting) return;
    setSubmitting(true);
    setMessage(undefined);
    const submissionId = recordSubmissionId.current ?? crypto.randomUUID();
    recordSubmissionId.current = submissionId;
    try {
      const clientData = await buildClientPayload();
      const response = await fetch('/api/records/quarterly-submit', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          submissionId, fingerprint: recordPreview.fingerprint, nino, businessId, taxYear,
          fromDate: recordPreview.fromDate, toDate: recordPreview.toDate, adjustments: reviewedAdjustments, confirm: true, clientData,
        }),
      });
      const result = await response.json().catch(() => ({}));
      if (!response.ok) {
        throw new Error(typeof result.error === 'string' ? result.error : 'Check HMRC and submission history before retrying.');
      }
      setMessage({ kind: 'success', text: `HMRC Sandbox received the record-based update. Submission reference: ${submissionId}` });
      recordSubmissionId.current = undefined;
      setRecordPreview(undefined);
      setConfirmRecordSubmission(false);
    } catch (error) {
      setMessage({
        kind: 'error',
        text: `${error instanceof Error ? error.message : 'Check HMRC before retrying.'} Submission reference: ${submissionId}`,
      });
    } finally {
      setSubmitting(false);
    }
  }

  async function loadRecordSubmissions() {
    if (!businessId || !taxYear) return;
    try {
      const filters = new URLSearchParams({ businessId, taxYear });
      const response = await fetch(`/api/records/submissions?${filters}`);
      const result = await response.json();
      if (!response.ok) throw new Error(typeof result.error === 'string' ? result.error : 'Unable to load submission history.');
      setRecordSubmissions({ businessId, taxYear, submissions: result.submissions });
    } catch (error) {
      setMessage({ kind: 'error', text: error instanceof Error ? error.message : 'Unable to load submission history.' });
    }
  }

  async function retrieveHmrcHistory() {
    if (!nino || !businessId || !taxYear || historyLoading) return;
    setHistoryLoading(true);
    setHmrcHistory(undefined);
    try {
      const clientData = await buildClientPayload();
      const response = await fetch('/api/hmrc/userRestrictedAuth/quarterlyUpdateHistory', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ clientData, nino, businessId, taxYear }),
      });
      const result = await response.json();
      if (!response.ok) throw new Error(typeof result.error === 'string' ? result.error : 'Unable to retrieve HMRC updates.');
      setHmrcHistory({ nino, businessId, taxYear, updates: result.updates });
    } catch (error) {
      setMessage({ kind: 'error', text: error instanceof Error ? error.message : 'Unable to retrieve HMRC updates.' });
    } finally {
      setHistoryLoading(false);
    }
  }

  async function reconcileSubmission() {
    if (!reconcileId || !reconcileDecision || !reconcileNote.trim() || submitting) return;
    setSubmitting(true);
    try {
      const response = await fetch('/api/records/submissions', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ submissionId: reconcileId, decision: reconcileDecision, note: reconcileNote, confirm: true }),
      });
      const result = await response.json();
      if (!response.ok) throw new Error(typeof result.error === 'string' ? result.error : 'Unable to record the check.');
      setReconcileId(undefined);
      setReconcileDecision('');
      setReconcileNote('');
      setMessage({ kind: 'success', text: 'Your HMRC check was recorded. The original uncertain outcome remains in the history.' });
      await loadRecordSubmissions();
    } catch (error) {
      setMessage({ kind: 'error', text: error instanceof Error ? error.message : 'Unable to record the check.' });
    } finally {
      setSubmitting(false);
    }
  }

  async function submitUpdate(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
  }

  function updateAdjustment(index: number, patch: Partial<AdjustmentDraft>) {
    reviewRevision.current += 1;
    setAdjustments((current) => current.map((item, i) => i === index ? { ...item, ...patch } : item));
    setRecordPreview(undefined);
    setConfirmRecordSubmission(false);
  }

  if ((!validPeriod || !nino || !businessId) && !incomeTransfer && !incomeTransferApplied) {
    return (
      <div className="border-2 border-blue-400 bg-linear-to-tr from-gray-200 to-40% to-gray-50 shadow-md rounded-2xl p-4 mt-6">
        <p className="text-center text-gray-700">
          This update link is missing a valid business or reporting period. Return to your obligations and select a quarterly update.
        </p>
      </div>
    );
  }

  return (
    <>
      <div className="border-2 border-blue-400 bg-linear-to-tr from-gray-200 to-40% to-gray-50 shadow-2xl rounded-2xl p-4 mt-6 flex flex-col w-full">
        <div className="mb-5 border-b border-sky-100 pb-4">
          {validPeriod && startDate && endDate && taxYear ? (
            <>
              <h2 className="font-extrabold text-2xl text-center">Review Update Period</h2>
              <dl className="mx-auto mt-4 grid max-w-2xl grid-cols-[auto_1fr] gap-x-5 gap-y-2 text-sm sm:text-base">
                <dt className="font-semibold text-gray-700">Period</dt>
                <dd>{displayDate(startDate)} to {displayDate(endDate)}</dd>
                <dt className="font-semibold text-gray-700">Tax year</dt>
                <dd>{taxYear}</dd>
                <dt className="font-semibold text-gray-700">Business ID</dt>
                <dd className="break-all">{businessId ?? 'Not selected'}</dd>
              </dl>
              {isCumulative && (
                <p className="mx-auto mt-4 max-w-2xl text-sm text-gray-700">
                  For {taxYear}, HMRC requires cumulative totals. Check the reporting start against your HMRC election and business commencement. Calendar-election transitions can change the start date; HMRC checks the submitted dates.
                </p>
              )}
            </>
          ) : (
            <>
              <h2 className="font-extrabold text-2xl text-center">Figures transferred from Income</h2>
              <p className="mx-auto mt-4 max-w-2xl text-center text-sm text-amber-800">
                Select a business and quarterly reporting period from your obligations before submitting these figures.
              </p>
            </>
          )}
        </div>

        <form onSubmit={submitUpdate} className="mx-auto flex w-full max-w-3xl flex-col gap-5">
        {validPeriod && validIdentity && (
          <fieldset className="rounded-lg border border-blue-300 bg-white/60 p-4">
            <legend className="px-2 text-xl font-bold text-gray-900">Saved records</legend>
            <p className="my-3 text-sm text-gray-600">
              Submission totals come from saved records. Add missing transactions as digital records, not as adjustments. Only enter legitimate category adjustments, with an explanation; the app does not determine tax eligibility.
            </p>
            <label className="flex flex-col gap-1 text-sm font-semibold text-gray-700">Reporting start date
              <input type="date" value={fromDate ?? ''} onChange={(event) => { reviewRevision.current += 1; setRangeStart(event.target.value); setRecordPreview(undefined); setConfirmRecordSubmission(false); }}
                className="rounded-lg border border-gray-300 bg-white px-3 py-2" />
            </label>
            <p className="my-3 text-sm text-gray-600">Confirm the start date for this business and year, including any calendar election or commencement. The selected dates are not proof of an HMRC obligation.</p>
            {adjustments.map((line, index) => (
              <div key={index} className="my-4 border-t border-sky-100 pt-3">
                <label className="flex flex-col gap-1 text-sm font-semibold text-gray-700">Adjustment type
                  <select value={line.section} onChange={(event) => updateAdjustment(index, { section: event.target.value as AdjustmentDraft['section'], category: event.target.value === 'income' ? 'turnover' : 'costOfGoods' })}
                    className="rounded-lg border border-gray-300 bg-white px-3 py-2">
                    <option value="income">Income</option><option value="expense">Expense</option><option value="disallowable">Disallowable expense</option>
                  </select>
                </label>
                <label className="mt-3 flex flex-col gap-1 text-sm font-semibold text-gray-700">Adjustment category
                  <select value={line.category} onChange={(event) => updateAdjustment(index, { category: event.target.value })}
                    className="rounded-lg border border-gray-300 bg-white px-3 py-2">
                    {line.section === 'income' ? <><option value="turnover">Turnover</option><option value="other">Other income</option>{supportsTaxTakenOffTradingIncome && <option value="taxTakenOffTradingIncome">Tax taken off trading income (not CIS)</option>}</>
                      : expenseFields.map(({ name, label }) => <option key={name} value={name}>{label}</option>)}
                  </select>
                </label>
                <label className="mt-3 flex flex-col gap-1 text-sm font-semibold text-gray-700">Change in pounds
                  <input type="number" step="0.01" value={line.amount} onChange={(event) => updateAdjustment(index, { amount: event.target.value })}
                    className="rounded-lg border border-gray-300 bg-white px-3 py-2" />
                </label>
                <label className="mt-3 flex flex-col gap-1 text-sm font-semibold text-gray-700">Adjustment explanation
                  <textarea maxLength={500} value={line.explanation} onChange={(event) => updateAdjustment(index, { explanation: event.target.value })}
                    className="rounded-lg border border-gray-300 bg-white px-3 py-2" />
                </label>
                <button type="button" onClick={() => { reviewRevision.current += 1; setAdjustments((current) => current.filter((_, i) => i !== index)); setRecordPreview(undefined); setConfirmRecordSubmission(false); }}
                  className="mt-2 rounded-lg border border-blue-500 px-3 py-2 text-sm font-semibold text-blue-800 hover:bg-blue-50">Remove adjustment</button>
              </div>
            ))}
            <button type="button" onClick={() => { reviewRevision.current += 1; setAdjustments((current) => [...current, { section: 'expense', category: 'costOfGoods', amount: '', explanation: '' }]); setRecordPreview(undefined); setConfirmRecordSubmission(false); }}
              className="mt-3 rounded-lg border border-blue-500 px-3 py-2 text-sm font-semibold text-blue-800 hover:bg-blue-50">Add category adjustment</button>
            <button type="button" onClick={reviewRecords} disabled={previewLoading}
              className="w-fit rounded-lg bg-linear-to-tr from-blue-700 to-blue-400 px-4 py-2 font-semibold text-white shadow-sm hover:to-blue-500 disabled:cursor-not-allowed disabled:opacity-50">
              {previewLoading ? 'Loading records...' : 'Review saved record totals'}
            </button>
            {previewError && <p role="alert" className="my-3 text-sm font-semibold text-red-700">{previewError}</p>}
            {recordPreview && recordPreview.selectedBusinessId === businessId
              && recordPreview.fromDate === fromDate
              && recordPreview.toDate === endDate && (
              <div className="mt-4 text-sm text-gray-700">
                <p className="font-semibold">Environment: HMRC Sandbox; business: {businessId}; tax year: {taxYear}; period: {displayDate(recordPreview.fromDate)} to {displayDate(recordPreview.toDate)}.</p>
                <p>Refresh after changing records.</p>
                {recordPreview.totals.length === 0 ? <p>No active records in this range.</p> : (
                  <ul>
                    {recordPreview.totals.map((total) => (
                      <li key={`${total.recordType}-${total.category}`}>
                        {total.recordType} — {total.category}: £{total.amountGbp} ({total.recordCount} records)
                      </li>
                    ))}
                  </ul>
                )}
                {recordPreview.records && recordPreview.records.length > 0 && (
                  <details className="mt-4 border-t border-sky-100 pt-3">
                    <summary className="cursor-pointer font-semibold text-gray-700">Records included in this review</summary>
                    <ul>
                      {recordPreview.records.map((record) => (
                        <li key={record.id}>
                          {record.date} — {record.recordType} — {record.category}: £{record.amountGbp} — {record.description || 'No description'} (version {record.version})
                        </li>
                      ))}
                    </ul>
                  </details>
                )}
                {recordPreview.mappingError && <p role="alert" className="my-3 text-sm font-semibold text-red-700">{recordPreview.mappingError}</p>}
                {recordPreview.fingerprint && (
                  <div className="mt-4">
                    <p className="my-3 text-sm text-gray-600">
                      Review the exact payload and explained adjustments. A later update can invalidate year-end adjustments.
                    </p>
                    <pre className="mt-2 overflow-auto text-sm text-gray-700">{JSON.stringify(recordPreview.cumulativePayload, null, 2)}</pre>
                    <label className="flex items-start gap-2 text-sm text-gray-700">
                      <input type="checkbox" checked={confirmRecordSubmission} onChange={(event) => setConfirmRecordSubmission(event.target.checked)} className="mt-1" />
                      I reviewed these records, dates and adjustments and understand the figures sent.
                    </label>
                    <button type="button" onClick={submitRecords} disabled={!confirmRecordSubmission || submitting}
                      className="mt-4 w-fit rounded-lg bg-linear-to-tr from-blue-700 to-blue-400 px-4 py-2 font-semibold text-white shadow-sm hover:to-blue-500 disabled:cursor-not-allowed disabled:opacity-50">
                      Submit reviewed records to HMRC Sandbox
                    </button>
                  </div>
                )}
              </div>
            )}
            <button type="button" onClick={loadRecordSubmissions}
              className="mt-4 w-fit rounded-lg bg-linear-to-tr from-blue-700 to-blue-400 px-4 py-2 font-semibold text-white shadow-sm hover:to-blue-500">
              Review record submission history
            </button>
            <button type="button" onClick={retrieveHmrcHistory} disabled={historyLoading}
              className="ml-3 mt-4 w-fit rounded-lg border border-blue-500 px-3 py-2 text-sm font-semibold text-blue-800 hover:bg-blue-50 disabled:opacity-50">
              Retrieve HMRC updates
            </button>
            <p className="my-3 text-sm text-gray-600">Compare HMRC&apos;s retrieved figures with your recorded snapshot. A matching summary alone may not prove which attempt HMRC received.</p>
            {taxYear && Number(taxYear.slice(0, 4)) < 2023 && <p className="my-3 text-sm text-gray-600">For older years HMRC&apos;s list can cover multiple periods; check each period&apos;s dates instead of assuming every result belongs to the selected tax year.</p>}
            {hmrcHistory && hmrcHistory.nino === nino && hmrcHistory.businessId === businessId && hmrcHistory.taxYear === taxYear
              && <pre className="mt-2 overflow-auto text-sm text-gray-700">{JSON.stringify(hmrcHistory.updates, null, 2)}</pre>}
            <p className="my-3 text-sm text-gray-600">
              This history and its uncertain-outcome safeguard cover reviewed submissions and adjustments.
            </p>
            {recordSubmissions && recordSubmissions.businessId === businessId && recordSubmissions.taxYear === taxYear && (
              <div className="mt-4 text-sm text-gray-700">
                {recordSubmissions.submissions.length === 0 ? <p>No record-based submissions found.</p> : recordSubmissions.submissions.map((submission) => (
                  <div key={submission.submissionId} className="border-t border-sky-100 py-3">
                    <p>{submission.fromDate} to {submission.toDate}: {submission.outcome} — {submission.submissionId}</p>
                    <details className="mt-2 border-t border-sky-100 pt-3">
                      <summary className="cursor-pointer font-semibold text-gray-700">Prepared payload snapshot</summary>
                      <pre className="mt-2 overflow-auto text-sm text-gray-700">{JSON.stringify({ payload: submission.payload, adjustments: submission.quarterlyAdjustments }, null, 2)}</pre>
                    </details>
                    {submission.reconciliation && <p>HMRC check recorded: {submission.reconciliation.decision}. {submission.reconciliation.note}</p>}
                    {(submission.outcome === 'pending' || submission.outcome === 'unknown') && !submission.reconciliation && (
                      <>
                        <p>Check HMRC directly before deciding whether the update was received. Record your check before sending another update for this business and year.</p>
                        <button type="button" onClick={() => { setReconcileId(submission.submissionId); setReconcileDecision(''); setReconcileNote(''); }}
                          className="mt-2 w-fit rounded-lg bg-linear-to-tr from-blue-700 to-blue-400 px-4 py-2 font-semibold text-white shadow-sm hover:to-blue-500">
                          Record HMRC check
                        </button>
                        {reconcileId === submission.submissionId && (
                          <div className="mt-3">
                            <label className="flex items-center gap-2"><input type="radio" name="reconciliation" checked={reconcileDecision === 'received'} onChange={() => setReconcileDecision('received')} /> I checked HMRC and the update was received</label>
                            <label className="flex items-center gap-2"><input type="radio" name="reconciliation" checked={reconcileDecision === 'not-received'} onChange={() => setReconcileDecision('not-received')} /> I checked HMRC and the update was not received</label>
                            <label className="flex flex-col gap-1 text-sm font-semibold text-gray-700">
                              How did you check?
                              <textarea value={reconcileNote} maxLength={500} onChange={(event) => setReconcileNote(event.target.value)} className="rounded-lg border border-gray-300 bg-white px-3 py-2" />
                            </label>
                            <button type="button" onClick={reconcileSubmission} disabled={!reconcileDecision || !reconcileNote.trim() || submitting}
                              className="mt-2 w-fit rounded-lg bg-linear-to-tr from-blue-700 to-blue-400 px-4 py-2 font-semibold text-white shadow-sm hover:to-blue-500 disabled:cursor-not-allowed disabled:opacity-50">
                              Save HMRC check
                            </button>
                          </div>
                        )}
                      </>
                    )}
                  </div>
                ))}
              </div>
            )}
          </fieldset>
        )}
        <p className="text-sm text-gray-700">The calculator below is illustrative only. Its manually entered totals cannot be submitted; use the reviewed record and adjustment flow above.</p>
        <fieldset className="rounded-lg border border-blue-300 bg-white/60 p-4">
          <legend className="px-2 text-xl font-bold text-gray-900">Revenue</legend>
          <MoneyInput label="Turnover" value={income.turnover} onChange={(value) => updateIncome('turnover', value)} />
          <MoneyInput label="Other income" value={income.other} onChange={(value) => updateIncome('other', value)} />
          {supportsTaxTakenOffTradingIncome && (
            <MoneyInput label="Tax taken off trading income" value={income.taxTakenOffTradingIncome} onChange={(value) => updateIncome('taxTakenOffTradingIncome', value)} />
          )}
        </fieldset>

        <fieldset className="rounded-lg border border-blue-300 bg-white/60 p-4">
          <legend className="px-2 text-xl font-bold text-gray-900">Expenses</legend>
          <div className="mb-4 flex flex-wrap gap-4 text-sm">
            <label className="flex items-center gap-2">
              <input type="radio" name="expense-mode" checked={expenseMode === 'consolidated'} onChange={() => setExpenseMode('consolidated')} />
              Consolidated expenses
            </label>
            <label className="flex items-center gap-2">
              <input type="radio" name="expense-mode" checked={expenseMode === 'itemised'} onChange={() => setExpenseMode('itemised')} />
              Itemised expenses
            </label>
          </div>

          {expenseMode === 'consolidated' ? (
            <>
              <div className="space-y-3">
                <MoneyInput label="Total expenses" value={consolidatedExpenses} onChange={setConsolidatedExpenses} allowNegative={signedConsolidated} />
                <label className="flex items-start gap-2 text-sm text-gray-700">
                  <input
                    type="checkbox"
                    checked={confirmedThreshold}
                    onChange={(event) => setConfirmedThreshold(event.target.checked)}
                    className="mt-1"
                  />
                  I confirm this business is eligible to use consolidated expenses (annual turnover below £90,000).
                </label>
              </div>
              <div className="mt-4">
                <MoneyInput label="Total disallowable expenses" value={consolidatedDisallowableExpenses} onChange={setConsolidatedDisallowableExpenses} allowNegative={signedConsolidated} />
                <p className="my-3 text-sm text-gray-600">
                  Total expenses includes the disallowable amount. The illustration subtracts it to show an allowable total.
                </p>
                {allowableConsolidated === undefined ? (
                  <p role="alert" className="text-sm font-semibold text-red-700">
                    Enter valid amounts to two decimal places within HMRC limits. When both totals are non-negative, disallowable expenses cannot exceed total expenses.
                  </p>
                ) : (
                  <p className="text-sm text-gray-700">Illustrative allowable expenses: {pounds(allowableConsolidated)}</p>
                )}
              </div>
            </>
          ) : (
            <>
              <div className="grid gap-4 sm:grid-cols-2">
                {expenseFields.map(({ name, label }) => (
                  <MoneyInput key={name} label={label} value={expenses[name]} onChange={(value) => updateExpense(name, value)} allowNegative={supportsNegativeSelfEmploymentExpense(startYear, name)} />
                ))}
                  <MoneyInput label="Total expenses" value={String(expenseTotal.toFixed(2))} disabled allowNegative={isCumulative}/>
              </div>
              <details
                className="mt-4 border-t border-sky-100 pt-3"
                open={showDisallowableExpenses}
                onToggle={(event: SyntheticEvent<HTMLDetailsElement>) => setShowDisallowableExpenses(event.currentTarget.open)}
              >
                <summary className="cursor-pointer font-semibold text-gray-700">Disallowable expenses</summary>
                <p className="my-3 text-sm text-gray-600">Enter the part of each expense category that is not allowable for tax. Leave categories at zero when not applicable.</p>
                <div className="grid gap-4 sm:grid-cols-2">
                  {expenseFields.map(({ name, label }) => (
                    <MoneyInput
                      key={`${name}-disallowable`}
                      label={`${label} not allowable`}
                      value={disallowableExpenses[`${name}Disallowable`]}
                      onChange={(value) => setDisallowableExpenses((current) => ({ ...current, [`${name}Disallowable`]: value }))}
                      allowNegative={supportsNegativeSelfEmploymentExpense(startYear, `${name}Disallowable`, true)}
                    />
                  ))}
                  <MoneyInput label="Total disallowable expenses" value={String(disallowableExpensesTotal.toFixed(2))} disabled allowNegative={isCumulative}/>
                </div>
              </details>
            </>
          )}
          
        </fieldset>

        <fieldset className="rounded-lg border border-blue-300 bg-white/60 p-4">
          <legend className="px-2 text-xl font-bold text-gray-900">Summary</legend>
          <dl className="-mt-2 grid grid-cols-[1fr_auto] gap-y-1 text-gray-700">
            <dt>Total Revenue</dt><dd className="flex justify-self-end mr-2">{pounds(incomeTotal)}</dd>
            <dt></dt><dd className="flex justify-self-end -mt-3 -mb-5"> -</dd>
            <dt>Total Expenses</dt><dd className="flex justify-self-end mr-2">{pounds(expenseTotal)}</dd>
            <dt></dt><dd className="-mt-6 -mb-4">{pounds(incomeTotal-expenseTotal).split('').map((char)=>{return('_')})}___</dd>
            <dt className="font-bold text-gray-900">Net Profit</dt>
            <dd className="font-bold text-gray-900 mr-2">{pounds(netProfit)}</dd>
            <dt></dt><dd className="flex justify-self-end -mt-3 -mb-5"> +</dd>
            <dt>Disallowable Expenses</dt><dd className="flex justify-self-end mr-2">{pounds(disallowableExpensesTotal)}</dd>
            <dt></dt><dd className="-mt-6 -mb-4">{pounds((netProfit)).split('').map((char)=>{return('_')})}___</dd>
            <dt className="font-bold text-gray-900">Profit after entered disallowable expenses</dt>
            <dd className="font-bold text-gray-900 mr-2">{pounds(netProfit + disallowableExpensesTotal)}</dd>

          </dl>
          <p className="my-3 text-sm text-gray-600">
            This is not an HMRC tax calculation. It excludes other year-end adjustments and allowances; tax taken off trading income is not deducted from revenue here.
          </p>
        </fieldset>

        {message && (
          <p role="status" className={message.kind === 'success' ? 'font-semibold text-green-700' : 'font-semibold text-red-700'}>
            {message.text}
          </p>
        )}

        <button
          type="submit"
          disabled={!canSubmit}
          className="w-fit self-center rounded-lg bg-linear-to-tr from-blue-700 to-blue-400 px-4 py-2 font-semibold text-white shadow-sm hover:to-blue-500 disabled:cursor-not-allowed disabled:opacity-50"
        >
          Illustration only — use reviewed records above
        </button>
        </form>
      </div>
      {taxYear && nino && businessId && (
        <SelfAssessmentTaxCalculations
          nino={nino}
          businessId={businessId}
          taxYear={taxYear}
        />
      )}
      {taxYear && nino && (
        <IndividualTaxCalculation
          nino={nino}
          taxYear={taxYear}
          calculationType="in-year"
        />
      )}
    </>
  )
}