'use client';

import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import Link from 'next/link';
import {
  RECORD_CATEGORIES,
  type DigitalRecordInput,
  type RecordBusinessType,
  type DigitalRecordType,
} from '@/lib/digitalRecords';
import { isValidTaxYear } from '@/app/api/utils/hmrcValidation';

type Business = {
  recordBusinessId: string;
  hmrcBusinessId: string;
  typeOfBusiness: RecordBusinessType;
  tradingName: string | null;
  isActive: boolean;
};
type RecordRow = DigitalRecordInput & {
  id: string;
  recordBusinessId: string;
  version: number;
  archivedAt: string | null;
  hasSubmission: boolean;
  submittedVersion: number | null;
};
type RecordHistory = {
  history: { id: string | number; recordVersion: number; action: string; snapshot: unknown; occurredAt: string }[];
  submissions: {
    submissionId: string;
    taxYear: string;
    periodStart: string;
    periodEnd: string;
    outcome: string;
    hmrcStatus: number | null;
    correlationId: string | null;
    createdAt: string;
    recordVersion: number;
  }[];
};
type Filters = {
  businessId: string;
  taxYear: string;
  fromDate: string;
  toDate: string;
  query: string;
  recordType: string;
  category: string;
  status: 'active' | 'archived' | 'all';
};

const pageSize = 50;
const emptyRecord: DigitalRecordInput = {
  recordDate: '',
  recordType: 'income',
  category: 'turnover',
  description: '',
  sourceAmount: '',
  sourceCurrency: 'GBP',
  amountGbp: '',
  exchangeRate: null,
  exchangeRateDate: null,
  exchangeRateSource: null,
  foreignPropertyId: null,
  foreignPropertyCountryCode: null,
};
const inputClass = 'mt-1 block w-full rounded-md border border-gray-400 bg-white p-2 text-gray-900';
const buttonClass = 'rounded-lg bg-blue-700 px-4 py-2 font-semibold text-white hover:bg-blue-800 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-700 disabled:cursor-not-allowed disabled:opacity-50';

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

async function readResponse(response: Response): Promise<unknown> {
  try {
    return await response.json();
  } catch {
    throw new Error('The server returned an unexpected response.');
  }
}

function responseError(body: unknown, fallback: string): string {
  return isObject(body) && typeof body.error === 'string' ? body.error : fallback;
}

function isBusiness(value: unknown): value is Business {
  return isObject(value)
    && typeof value.recordBusinessId === 'string'
    && typeof value.hmrcBusinessId === 'string'
    && (value.typeOfBusiness === 'self-employment' || value.typeOfBusiness === 'uk-property' || value.typeOfBusiness === 'foreign-property')
    && (typeof value.tradingName === 'string' || value.tradingName === null)
    && typeof value.isActive === 'boolean';
}

function isRecordHistory(value: unknown): value is RecordHistory {
  return isObject(value)
    && Array.isArray(value.history)
    && value.history.every((entry: unknown) =>
      isObject(entry)
      && (typeof entry.id === 'string' || typeof entry.id === 'number')
      && typeof entry.recordVersion === 'number'
      && typeof entry.action === 'string'
      && typeof entry.occurredAt === 'string')
    && Array.isArray(value.submissions)
    && value.submissions.every((submission: unknown) =>
      isObject(submission)
      && typeof submission.submissionId === 'string'
      && typeof submission.taxYear === 'string'
      && typeof submission.periodStart === 'string'
      && typeof submission.periodEnd === 'string'
      && typeof submission.outcome === 'string'
      && (typeof submission.hmrcStatus === 'number' || submission.hmrcStatus === null)
      && (typeof submission.correlationId === 'string' || submission.correlationId === null)
      && typeof submission.createdAt === 'string'
      && typeof submission.recordVersion === 'number');
}

function isRecordRow(value: unknown): value is RecordRow {
  return isObject(value)
    && typeof value.id === 'string'
    && typeof value.recordBusinessId === 'string'
    && typeof value.recordDate === 'string'
    && (value.recordType === 'income' || value.recordType === 'expense')
    && typeof value.category === 'string'
    && typeof value.description === 'string'
    && (typeof value.exchangeRate === 'string' || value.exchangeRate === null)
    && (typeof value.exchangeRateDate === 'string' || value.exchangeRateDate === null)
    && (typeof value.exchangeRateSource === 'string' || value.exchangeRateSource === null)
    && (typeof value.foreignPropertyId === 'string' || value.foreignPropertyId === null)
    && (typeof value.foreignPropertyCountryCode === 'string' || value.foreignPropertyCountryCode === null)
    && typeof value.amountGbp === 'string'
    && typeof value.sourceAmount === 'string'
    && typeof value.sourceCurrency === 'string'
    && typeof value.version === 'number'
    && (typeof value.archivedAt === 'string' || value.archivedAt === null)
    && typeof value.hasSubmission === 'boolean'
    && (typeof value.submittedVersion === 'number' || value.submittedVersion === null);
}

export default function RecordsWorkspace() {
  const [businesses, setBusinesses] = useState<Business[]>([]);
  const [businessesLoading, setBusinessesLoading] = useState(true);
  const [businessesError, setBusinessesError] = useState('');
  const [filters, setFilters] = useState<Filters>({
    businessId: '', taxYear: '', fromDate: '', toDate: '', query: '', recordType: '', category: '', status: 'active',
  });
  const [records, setRecords] = useState<RecordRow[]>([]);
  const [nextOffset, setNextOffset] = useState<number | null>(null);
  const [offset, setOffset] = useState(0);
  const [recordsLoading, setRecordsLoading] = useState(true);
  const [recordsError, setRecordsError] = useState('');
  const [form, setForm] = useState<DigitalRecordInput>(emptyRecord);
  const [formBusinessId, setFormBusinessId] = useState('');
  const [editing, setEditing] = useState<RecordRow | null>(null);
  const [saving, setSaving] = useState(false);
  const [formMessage, setFormMessage] = useState('');
  const [formError, setFormError] = useState('');
  const [historyRecord, setHistoryRecord] = useState<RecordRow | null>(null);
  const [history, setHistory] = useState<RecordHistory | null>(null);
  const [historyError, setHistoryError] = useState('');
  const [historyLoading, setHistoryLoading] = useState(false);
  const recordsRequest = useRef(0);
  const historyRequest = useRef(0);

  const selectedBusiness = businesses.find((business) => business.recordBusinessId === formBusinessId);
  const businessType = selectedBusiness?.typeOfBusiness;
  const categories = useMemo(
    () => businessType ? RECORD_CATEGORIES[businessType][form.recordType] : [],
    [businessType, form.recordType],
  );
  const foreignUsesPropertyId = businessType === 'foreign-property' && form.recordDate >= '2026-04-06';

  useEffect(() => {
    let active = true;
    async function loadBusinesses() {
      try {
        const response = await fetch('/api/records/businesses?includeInactive=true', { cache: 'no-store' });
        const body = await readResponse(response);
        if (!response.ok) throw new Error(responseError(body, 'Unable to load your businesses.'));
        if (!isObject(body) || !Array.isArray(body.businesses) || !body.businesses.every(isBusiness)) {
          throw new Error('The server returned an unexpected business list.');
        }
        if (!active) return;
        setBusinesses(body.businesses);
        const firstActive = body.businesses.find((business) => business.isActive);
        if (firstActive) {
          setFormBusinessId(firstActive.recordBusinessId);
          setForm((current) => ({
            ...current,
            category: RECORD_CATEGORIES[firstActive.typeOfBusiness].income[0],
          }));
        }
      } catch (error) {
        if (active) setBusinessesError(error instanceof Error ? error.message : 'Unable to load your businesses.');
      } finally {
        if (active) setBusinessesLoading(false);
      }
    }
    void loadBusinesses();
    return () => { active = false; };
  }, []);

  const loadRecords = useCallback(async () => {
    const requestId = ++recordsRequest.current;
    setRecordsLoading(true);
    setRecordsError('');
    try {
      const params = new URLSearchParams({ limit: String(pageSize), offset: String(offset), status: filters.status });
      if (filters.businessId) params.set('businessId', filters.businessId);
      if (filters.taxYear) params.set('taxYear', filters.taxYear);
      if (filters.fromDate) params.set('fromDate', filters.fromDate);
      if (filters.toDate) params.set('toDate', filters.toDate);
      if (filters.query) params.set('q', filters.query);
      if (filters.recordType) params.set('recordType', filters.recordType);
      if (filters.category) params.set('category', filters.category);
      const response = await fetch(`/api/records?${params}`, { cache: 'no-store' });
      const body = await readResponse(response);
      if (!response.ok) throw new Error(responseError(body, 'Unable to load records.'));
      if (!isObject(body) || !Array.isArray(body.records) || !body.records.every(isRecordRow)
        || !(typeof body.nextOffset === 'number' || body.nextOffset === null)) {
        throw new Error('The server returned an unexpected record list.');
      }
      if (requestId !== recordsRequest.current) return;
      setRecords(body.records);
      setNextOffset(body.nextOffset);
    } catch (error) {
      if (requestId !== recordsRequest.current) return;
      setRecords([]);
      setNextOffset(null);
      setRecordsError(error instanceof Error ? error.message : 'Unable to load records.');
    } finally {
      if (requestId === recordsRequest.current) setRecordsLoading(false);
    }
  }, [filters, offset]);

  useEffect(() => { void loadRecords(); }, [loadRecords]);

  function changeFilter<K extends keyof Filters>(key: K, value: Filters[K]) {
    setFilters((current) => ({ ...current, [key]: value, ...(key === 'taxYear' && value ? { fromDate: '', toDate: '' } : {}) }));
    setOffset(0);
  }

  function changeForm<K extends keyof DigitalRecordInput>(key: K, value: DigitalRecordInput[K]) {
    setForm((current) => ({ ...current, [key]: value }));
    setFormError('');
  }

  function resetForm() {
    setEditing(null);
    setForm(emptyRecord);
    setFormError('');
    setFormMessage('');
  }

  function startEdit(record: RecordRow) {
    setEditing(record);
    setFormBusinessId(record.recordBusinessId);
    setForm({
      recordDate: record.recordDate,
      recordType: record.recordType,
      category: record.category,
      description: record.description,
      sourceAmount: record.sourceAmount,
      sourceCurrency: record.sourceCurrency,
      amountGbp: record.amountGbp,
      exchangeRate: record.exchangeRate,
      exchangeRateDate: record.exchangeRateDate,
      exchangeRateSource: record.exchangeRateSource,
      foreignPropertyId: record.foreignPropertyId,
      foreignPropertyCountryCode: record.foreignPropertyCountryCode,
    });
    setFormMessage('');
    setFormError('');
    document.getElementById('record-form')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  }

  async function saveRecord(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (saving || !formBusinessId || !businessType) return;
    setSaving(true);
    setFormError('');
    setFormMessage('');
    const body = {
      recordBusinessId: formBusinessId,
      ...form,
      ...(businessType === 'foreign-property'
        ? {}
        : { foreignPropertyId: null, foreignPropertyCountryCode: null }),
      ...(form.sourceCurrency === 'GBP'
        ? { exchangeRate: null, exchangeRateDate: null, exchangeRateSource: null }
        : {}),
    };
    try {
      const response = await fetch(editing ? `/api/records/${editing.id}` : '/api/records', {
        method: editing ? 'PATCH' : 'POST',
        headers: {
          'Content-Type': 'application/json',
          ...(editing ? { 'If-Match': `"${editing.version}"` } : {}),
        },
        body: JSON.stringify(body),
      });
      const result = await readResponse(response);
      if (!response.ok) throw new Error(responseError(result, 'The record was not saved.'));
      const savedRecord = isObject(result) && isObject(result.record)
        ? { ...result.record, hasSubmission: false, submittedVersion: null }
        : null;
      if (!savedRecord || !isRecordRow(savedRecord)) {
        throw new Error('The server returned an unexpected save response. Reload records before retrying.');
      }
      setFormMessage(editing ? 'Record correction saved; its prior version is preserved in history.' : 'Record saved.');
      setEditing(null);
      setForm(emptyRecord);
      await loadRecords();
    } catch (error) {
      setFormError(error instanceof Error ? error.message : 'The record was not saved.');
    } finally {
      setSaving(false);
    }
  }

  async function archiveRecord(record: RecordRow) {
    if (!window.confirm('Archive this record? It will remain in your history and exports.')) return;
    setRecordsError('');
    try {
      const response = await fetch(`/api/records/${record.id}`, {
        method: 'DELETE',
        headers: { 'If-Match': `"${record.version}"` },
      });
      if (!response.ok) {
        const body = await readResponse(response);
        throw new Error(responseError(body, 'The record was not archived.'));
      }
      await loadRecords();
    } catch (error) {
      setRecordsError(error instanceof Error ? error.message : 'The record was not archived.');
    }
  }

  async function showHistory(record: RecordRow) {
    const requestId = ++historyRequest.current;
    setHistoryRecord(record);
    setHistory(null);
    setHistoryError('');
    setHistoryLoading(true);
    try {
      const response = await fetch(`/api/records/${record.id}/history`, { cache: 'no-store' });
      const body = await readResponse(response);
      if (!response.ok) throw new Error(responseError(body, 'Unable to load record history.'));
      if (!isRecordHistory(body)) {
        throw new Error('The server returned unexpected history.');
      }
      if (requestId !== historyRequest.current) return;
      setHistory(body);
    } catch (error) {
      if (requestId !== historyRequest.current) return;
      setHistoryError(error instanceof Error ? error.message : 'Unable to load record history.');
    } finally {
      if (requestId === historyRequest.current) setHistoryLoading(false);
    }
  }

  const filteredBusiness = businesses.find((business) => business.recordBusinessId === filters.businessId);
  const filterCategories = filteredBusiness
    ? [...RECORD_CATEGORIES[filteredBusiness.typeOfBusiness].income, ...RECORD_CATEGORIES[filteredBusiness.typeOfBusiness].expense]
    : [];
  const filterInput = 'rounded-md border border-gray-400 bg-white p-2 text-gray-900';

  return (
    <section className="mx-auto max-w-6xl space-y-6 text-gray-900">
      <header>
        <h1 className="text-3xl font-bold">Digital records</h1>
        <p className="mt-2">Add, correct, review, and export transaction-level records. Amounts and categories are user supplied; the app does not decide tax deductibility.</p>
        <div className="mt-3 flex flex-wrap gap-4">
          <Link className="text-blue-700 underline" href="/account/records/import">Import records</Link>
          <Link className="text-blue-700 underline" href="/docs/user/record-csv">CSV template and guidance</Link>
          <a className="text-blue-700 underline" href="/api/records/export">Export all records and history (CSV)</a>
          <a className="text-blue-700 underline" href="mailto:dt@njtd.xyz?subject=Digital%20Tax%20-%20Account%20closure%20or%20data%20request">Account closure or data request</a>
        </div>
        <p className="mt-2 text-sm text-gray-700">
          Download an unfiltered export before an account-closure or deletion request. Closure and deletion are handled by the operator after identity verification; they are not immediate self-service actions.
        </p>
      </header>

      {businessesLoading && <p role="status">Loading verified businesses...</p>}
      {businessesError && <p role="alert" className="rounded-lg bg-red-50 p-3 text-red-900">{businessesError}</p>}
      {!businessesLoading && !businessesError && businesses.length === 0 && (
        <p className="rounded-lg bg-amber-50 p-3">No verified businesses found. Link HMRC and load businesses from <Link className="text-blue-700 underline" href="/account">your account</Link>.</p>
      )}

      <form id="record-form" onSubmit={saveRecord} className="space-y-4 rounded-lg border border-gray-300 p-4">
        <h2 className="text-xl font-bold">{editing ? 'Correct a record' : 'Add a record'}</h2>
        <p className="text-sm text-gray-700">Corrections create a new version. Already-submitted snapshots stay unchanged; review and submit corrected totals through Quarterly Updates.</p>
        <fieldset disabled={saving || businessesLoading} className="grid gap-4 sm:grid-cols-2 disabled:opacity-70">
          <label className="font-semibold">HMRC business
            <select className={inputClass} required value={formBusinessId} disabled={!!editing} onChange={(event) => {
              const nextBusinessId = event.target.value;
              const nextBusiness = businesses.find((business) => business.recordBusinessId === nextBusinessId);
              setFormBusinessId(nextBusinessId);
              if (nextBusiness) setForm((current) => ({
                ...current,
                recordType: 'income',
                category: RECORD_CATEGORIES[nextBusiness.typeOfBusiness].income[0],
                foreignPropertyId: null,
                foreignPropertyCountryCode: null,
              }));
            }}>
              <option value="">Select a business</option>
              {businesses.filter((business) => business.isActive || business.recordBusinessId === formBusinessId).map((business) => (
                <option key={business.recordBusinessId} value={business.recordBusinessId}>
                  {business.tradingName || business.typeOfBusiness} ({business.typeOfBusiness}, {business.hmrcBusinessId})
                </option>
              ))}
            </select>
          </label>
          <label className="font-semibold">Record date
            <input className={inputClass} type="date" required value={form.recordDate} onChange={(event) => {
              setForm((current) => ({ ...current, recordDate: event.target.value, foreignPropertyId: null, foreignPropertyCountryCode: null }));
            }} />
          </label>
          <label className="font-semibold">Income or expense
            <select className={inputClass} value={form.recordType} onChange={(event) => {
              const recordType = event.target.value as DigitalRecordType;
              setForm((current) => ({ ...current, recordType, category: businessType ? RECORD_CATEGORIES[businessType][recordType][0] : '' }));
            }}>
              <option value="income">Income</option><option value="expense">Expense</option>
            </select>
          </label>
          <label className="font-semibold">HMRC category
            <select className={inputClass} required value={form.category} onChange={(event) => changeForm('category', event.target.value)}>
              {categories.map((category) => <option key={category} value={category}>{category}</option>)}
            </select>
          </label>
          <label className="font-semibold">Original amount
            <input className={inputClass} required inputMode="decimal" maxLength={20} value={form.sourceAmount} onChange={(event) => changeForm('sourceAmount', event.target.value)} />
          </label>
          <label className="font-semibold">Original currency (ISO 4217)
            <input className={inputClass} required pattern="[A-Z]{3}" maxLength={3} value={form.sourceCurrency} onChange={(event) => {
              const sourceCurrency = event.target.value.toUpperCase();
              setForm((current) => ({
                ...current,
                sourceCurrency,
                ...(sourceCurrency === 'GBP' ? { exchangeRate: null, exchangeRateDate: null, exchangeRateSource: null } : {}),
              }));
            }} />
          </label>
          <label className="font-semibold">Amount in GBP
            <input className={inputClass} required inputMode="decimal" maxLength={18} value={form.amountGbp} onChange={(event) => changeForm('amountGbp', event.target.value)} />
          </label>
          {form.sourceCurrency !== 'GBP' && <>
            <label className="font-semibold">GBP per unit of original currency
              <input className={inputClass} required inputMode="decimal" value={form.exchangeRate ?? ''} onChange={(event) => changeForm('exchangeRate', event.target.value || null)} />
            </label>
            <label className="font-semibold">Exchange-rate date
              <input className={inputClass} type="date" required value={form.exchangeRateDate ?? ''} onChange={(event) => changeForm('exchangeRateDate', event.target.value || null)} />
            </label>
            <label className="font-semibold sm:col-span-2">Exchange-rate source or method
              <input className={inputClass} required maxLength={120} value={form.exchangeRateSource ?? ''} onChange={(event) => changeForm('exchangeRateSource', event.target.value || null)} />
            </label>
          </>}
          {businessType === 'foreign-property' && (foreignUsesPropertyId
            ? <label className="font-semibold sm:col-span-2">HMRC foreign property ID (2026–27 onward)
              <input className={inputClass} required value={form.foreignPropertyId ?? ''} onChange={(event) => changeForm('foreignPropertyId', event.target.value || null)} />
              <span className="mt-1 block text-sm font-normal">Use the ID retrieved from HMRC Foreign Property Details; it is checked again before submission.</span>
            </label>
            : <label className="font-semibold">Foreign property country (ISO alpha-3)
              <input className={inputClass} required pattern="[A-Z]{3}" maxLength={3} value={form.foreignPropertyCountryCode ?? ''} onChange={(event) => changeForm('foreignPropertyCountryCode', event.target.value.toUpperCase() || null)} />
            </label>)}
          <label className="font-semibold sm:col-span-2">Description (optional)
            <textarea className={inputClass} maxLength={500} value={form.description} onChange={(event) => changeForm('description', event.target.value)} />
          </label>
        </fieldset>
        {formError && <p role="alert" className="rounded-lg bg-red-50 p-3 text-red-900">{formError}</p>}
        {formMessage && <p role="status" className="rounded-lg bg-green-50 p-3 text-green-900">{formMessage}</p>}
        <div className="flex flex-wrap gap-3">
          <button className={buttonClass} type="submit" disabled={saving || businessesLoading || !formBusinessId}>{saving ? 'Saving...' : editing ? 'Save correction' : 'Save record'}</button>
          {editing && <button className="rounded-lg border border-gray-500 px-4 py-2 font-semibold" type="button" disabled={saving} onClick={resetForm}>Cancel correction</button>}
        </div>
      </form>

      <section className="space-y-4 rounded-lg border border-gray-300 p-4" aria-labelledby="records-heading">
        <h2 id="records-heading" className="text-xl font-bold">Your records</h2>
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
          <label className="font-semibold">Business
            <select className={`${filterInput} mt-1 block w-full`} value={filters.businessId} onChange={(event) => changeFilter('businessId', event.target.value)}>
              <option value="">All businesses</option>
              {businesses.map((business) => <option key={business.recordBusinessId} value={business.recordBusinessId}>{business.tradingName || business.typeOfBusiness} ({business.typeOfBusiness})</option>)}
            </select>
          </label>
          <label className="font-semibold">Tax year
            <input className={`${filterInput} mt-1 block w-full`} placeholder="2026-27" value={filters.taxYear} onChange={(event) => changeFilter('taxYear', event.target.value)} />
          </label>
          <label className="font-semibold">From date
            <input className={`${filterInput} mt-1 block w-full`} type="date" disabled={!!filters.taxYear} value={filters.fromDate} onChange={(event) => changeFilter('fromDate', event.target.value)} />
          </label>
          <label className="font-semibold">To date
            <input className={`${filterInput} mt-1 block w-full`} type="date" disabled={!!filters.taxYear} value={filters.toDate} onChange={(event) => changeFilter('toDate', event.target.value)} />
          </label>
          <label className="font-semibold">Search description, category, or amount
            <input className={`${filterInput} mt-1 block w-full`} maxLength={120} value={filters.query} onChange={(event) => changeFilter('query', event.target.value)} />
          </label>
          <label className="font-semibold">Type
            <select className={`${filterInput} mt-1 block w-full`} value={filters.recordType} onChange={(event) => changeFilter('recordType', event.target.value)}>
              <option value="">All types</option><option value="income">Income</option><option value="expense">Expense</option>
            </select>
          </label>
          <label className="font-semibold">Category
            <select className={`${filterInput} mt-1 block w-full`} value={filters.category} onChange={(event) => changeFilter('category', event.target.value)}>
              <option value="">All categories</option>{[...new Set(filterCategories)].map((category) => <option key={category} value={category}>{category}</option>)}
            </select>
          </label>
          <label className="font-semibold">Status
            <select className={`${filterInput} mt-1 block w-full`} value={filters.status} onChange={(event) => changeFilter('status', event.target.value as Filters['status'])}>
              <option value="active">Active</option><option value="archived">Archived</option><option value="all">All</option>
            </select>
          </label>
        </div>
        {filters.taxYear && !isValidTaxYear(filters.taxYear) && <p role="alert" className="text-red-700">Enter a tax year in YYYY-YY format or clear the filter.</p>}
        <button type="button" className="rounded-lg border border-blue-700 px-4 py-2 font-semibold text-blue-800" onClick={() => void loadRecords()} disabled={recordsLoading}>Refresh records</button>
        {recordsLoading && <p role="status">Loading records...</p>}
        {recordsError && <p role="alert" className="rounded-lg bg-red-50 p-3 text-red-900">{recordsError}</p>}
        {!recordsLoading && !recordsError && records.length === 0 && <p>No records match these filters.</p>}
        {records.length > 0 && (
          <div className="overflow-x-auto">
            <table className="w-full border-collapse text-left text-sm">
              <thead><tr>{['Date', 'Business', 'Type / category', 'Original', 'GBP', 'History', 'Actions'].map((heading) => <th key={heading} scope="col" className="border p-2">{heading}</th>)}</tr></thead>
              <tbody>{records.map((record) => {
                const business = businesses.find((item) => item.recordBusinessId === record.recordBusinessId);
                return <tr key={record.id} className="align-top">
                  <td className="border p-2">{record.recordDate}<span className="block text-xs text-gray-600">{record.description || 'No description'}</span></td>
                  <td className="border p-2">{business?.tradingName || business?.typeOfBusiness || 'Business'}</td>
                  <td className="border p-2">{record.recordType} / {record.category}</td>
                  <td className="border p-2">{record.sourceAmount} {record.sourceCurrency}</td>
                  <td className="border p-2">£{record.amountGbp}</td>
                  <td className="border p-2">
                    v{record.version}
                    {record.hasSubmission && <span className="block text-xs text-blue-800">Submitted v{record.submittedVersion}{record.submittedVersion !== null && record.version > record.submittedVersion ? ' — changed since submission' : ''}</span>}
                    {record.archivedAt && <span className="block text-xs text-gray-600">Archived</span>}
                  </td>
                  <td className="border p-2">
                    <div className="flex flex-wrap gap-2">
                      <button type="button" className="text-blue-700 underline" onClick={() => void showHistory(record)}>History</button>
                      {!record.archivedAt && <button type="button" className="text-blue-700 underline" onClick={() => startEdit(record)}>Correct</button>}
                      {!record.archivedAt && <button type="button" className="text-red-700 underline" onClick={() => void archiveRecord(record)}>Archive</button>}
                    </div>
                  </td>
                </tr>;
              })}</tbody>
            </table>
          </div>
        )}
        <div className="flex flex-wrap items-center gap-3">
          <button type="button" className="rounded-lg border border-blue-700 px-4 py-2 font-semibold text-blue-800" disabled={recordsLoading || offset === 0} onClick={() => setOffset(Math.max(0, offset - pageSize))}>Previous</button>
          <span>Showing {records.length ? offset + 1 : 0}–{offset + records.length}</span>
          <button type="button" className="rounded-lg border border-blue-700 px-4 py-2 font-semibold text-blue-800" disabled={recordsLoading || nextOffset === null} onClick={() => { if (nextOffset !== null) setOffset(nextOffset); }}>Next</button>
        </div>
      </section>

      {historyRecord && <section className="space-y-3 rounded-lg border border-blue-300 p-4" aria-labelledby="history-heading">
        <div className="flex items-start justify-between gap-3">
          <h2 id="history-heading" className="text-xl font-bold">Record history — {historyRecord.recordDate}, {historyRecord.category}</h2>
          <button type="button" className="text-blue-700 underline" onClick={() => {
            historyRequest.current += 1;
            setHistoryRecord(null);
            setHistory(null);
            setHistoryLoading(false);
          }}>Close history</button>
        </div>
        {historyLoading && <p role="status">Loading history...</p>}
        {historyError && <p role="alert" className="text-red-700">{historyError}</p>}
        {history && <>
          <h3 className="font-bold">Record changes</h3>
          {history.history.length === 0 ? <p>No changes recorded.</p> : history.history.map((entry) => (
            <details key={entry.id} className="border-t py-2">
              <summary>{entry.action} — version {entry.recordVersion} — {new Date(entry.occurredAt).toLocaleString()}</summary>
              <pre className="mt-2 overflow-auto text-xs">{JSON.stringify(entry.snapshot, null, 2)}</pre>
            </details>
          ))}
          <h3 className="font-bold">Quarterly submissions</h3>
          {history.submissions.length === 0 ? <p>This record has not been associated with a submission.</p> : history.submissions.map((submission) => (
            <p key={submission.submissionId} className="border-t py-2">
              {submission.taxYear} ({submission.periodStart} to {submission.periodEnd}) — version {submission.recordVersion} — {submission.outcome}
              {submission.hmrcStatus ? ` — HMRC status ${submission.hmrcStatus}` : ''}
              {submission.correlationId ? ` — correlation ${submission.correlationId}` : ''}
            </p>
          ))}
        </>}
      </section>}
    </section>
  );
}
