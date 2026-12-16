import { createHash } from 'node:crypto';
import { NextRequest, NextResponse } from 'next/server';
import { HMRC_CONFIG } from '@/config/hmrc';
import { pool } from '@/lib/db';
import { isUuid } from '@/lib/digitalRecords';
import { getRecordUser, logRecordRouteError } from '@/lib/digitalRecordsServer';
import { tryAcquireSubmissionSlot } from '@/lib/recordSubmissionGuard';
import { getCurrentHmrcAccessToken, markCurrentHmrcAuthorizationRequired } from '@/lib/hmrcTokens';
import { buildFraudPreventionHeaders } from '../../../utils/buildFraudPreventionHeaders';
import { isFraudClientData } from '../../../utils/hmrcFraudValidation';
import { hmrcErrorResponse, isRecord, isValidBusinessId, isValidNino, isValidTaxYear, readHmrcBody, readJsonRecord, safeHmrcCorrelationId } from '../../../utils/hmrcValidation';
import { validateAnnualSubmission } from '../../../utils/annualSubmissionValidation';
import { propertyAnnualResponseToSubmission, validatePropertyAnnualSubmission, type PropertyBusinessType } from '../../../utils/propertyAnnualValidation';
import { reconciliationDifferences } from '@/lib/annualReconciliation';
import { mapSelfEmploymentQuarterlyRecords } from '@/lib/selfEmploymentQuarterlyRecords';
import { SELF_EMPLOYMENT_QUARTERLY_TOTALS_SQL } from '@/lib/selfEmploymentQuarterlyRecordsServer';
import { mapPropertyQuarterlyRecords } from '@/lib/propertyQuarterlyRecords';
import { PROPERTY_QUARTERLY_TOTALS_SQL } from '@/lib/propertyQuarterlyRecordsServer';

function canonical(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonical);
  if (isRecord(value)) return Object.fromEntries(Object.entries(value).sort(([a], [b]) => a.localeCompare(b)).map(([k, v]) => [k, canonical(v)]));
  return value;
}

export async function GET(request: NextRequest) {
  const auth = await getRecordUser();
  if (!auth.ok) return auth.response;
  const businessId = request.nextUrl.searchParams.get('businessId');
  const taxYear = request.nextUrl.searchParams.get('taxYear');
  if (!isValidBusinessId(businessId) || !isValidTaxYear(taxYear)) return NextResponse.json({ error: 'Invalid business or tax year' }, { status: 400 });
  try {
    const result = await pool.query(
      `SELECT s.id::text AS "submissionId", s.payload, s.outcome, s.hmrc_status AS "hmrcStatus",
              s.created_at AS "createdAt", s.hmrc_response->'reconciliation' AS reconciliation
       FROM public.record_annual_submissions s JOIN public.record_businesses b ON b.id = s.record_business_id AND b.user_id = s.user_id
       WHERE s.user_id = $1 AND b.hmrc_business_id = $2 AND s.tax_year = $3
       ORDER BY s.created_at DESC, s.id DESC LIMIT 100`, [auth.userId, businessId, taxYear],
    );
    return NextResponse.json({ submissions: result.rows }, { headers: { 'Cache-Control': 'private, no-store' } });
  } catch (error) {
    await logRecordRouteError('annual submission history', error);
    return NextResponse.json({ error: 'Unable to load annual submission history' }, { status: 500 });
  }
}

export async function PATCH(request: NextRequest) {
  const auth = await getRecordUser();
  if (!auth.ok) return auth.response;
  const parsed = await readJsonRecord(request);
  if (!parsed.ok) return NextResponse.json({ error: parsed.error }, { status: 400 });
  const { submissionId, decision, note, confirm } = parsed.value;
  if (!isUuid(submissionId) || (decision !== 'received' && decision !== 'not-received')
    || typeof note !== 'string' || !note.trim() || note.length > 500 || confirm !== true
    || Object.keys(parsed.value).some((key) => !['submissionId', 'decision', 'note', 'confirm'].includes(key))) {
    return NextResponse.json({ error: 'A checked outcome and explanation are required' }, { status: 400 });
  }
  let client;
  try {
    client = await pool.connect();
    const lookup = await client.query(
      `SELECT b.hmrc_business_id AS "businessId", s.tax_year AS "taxYear"
       FROM public.record_annual_submissions s JOIN public.record_businesses b ON b.id = s.record_business_id AND b.user_id = s.user_id
       WHERE s.id = $1 AND s.user_id = $2`, [submissionId, auth.userId],
    );
    if (!lookup.rows[0]) return NextResponse.json({ error: 'Submission not found' }, { status: 404 });
    await client.query('BEGIN');
    let finished = false;
    try {
      const lock = await client.query('SELECT pg_try_advisory_xact_lock(hashtext($1), hashtext($2)) AS acquired',
        [auth.userId, `${lookup.rows[0].businessId}:${lookup.rows[0].taxYear}`]);
      if (!lock.rows[0]?.acquired) return NextResponse.json({ error: 'A submission is still in progress' }, { status: 409 });
      const result = await client.query(
        `UPDATE public.record_annual_submissions SET hmrc_response = hmrc_response ||
           jsonb_build_object('reconciliation', jsonb_build_object('decision', $3::text, 'note', $4::text, 'checkedAt', now())), updated_at = now()
         WHERE id = $1 AND user_id = $2 AND outcome IN ('pending', 'unknown')
           AND hmrc_response->'reconciliation' IS NULL RETURNING id`, [submissionId, auth.userId, decision, note.trim()],
      );
      if (!result.rows[0]) return NextResponse.json({ error: 'This submission cannot be reconciled' }, { status: 409 });
      await client.query('COMMIT'); finished = true;
      return NextResponse.json({ success: true });
    } finally {
      if (!finished) try { await client.query('ROLLBACK'); } catch { client.release(true); client = undefined; }
    }
  } catch (error) {
    await logRecordRouteError('annual submission reconciliation', error);
    return NextResponse.json({ error: 'Unable to record the check' }, { status: 500 });
  } finally { client?.release(); }
}

export async function POST(request: NextRequest) {
  const auth = await getRecordUser();
  if (!auth.ok) return auth.response;
  const parsed = await readJsonRecord(request);
  if (!parsed.ok) return NextResponse.json({ error: parsed.error }, { status: 400 });
  const { action, clientData, nino, businessId, taxYear, annualSubmission, submissionId, confirm } = parsed.value;
  const businessType = parsed.value.businessType ?? 'self-employment';
  const keys = action === 'retrieve' || action === 'reconcile'
    ? ['action', 'clientData', 'nino', 'businessId', 'taxYear', 'businessType']
    : ['action', 'clientData', 'nino', 'businessId', 'taxYear', 'businessType', 'annualSubmission', 'submissionId', 'confirm'];
  if ((action !== 'retrieve' && action !== 'submit' && action !== 'reconcile') || Object.keys(parsed.value).some((key) => !keys.includes(key))
    || !isValidNino(nino) || !isValidBusinessId(businessId) || !isValidTaxYear(taxYear) || !isFraudClientData(clientData)
    || (businessType !== 'self-employment' && businessType !== 'uk-property' && businessType !== 'foreign-property')
    || (businessType !== 'self-employment' && Number(taxYear.slice(0, 4)) < 2025)
    || (action === 'submit' && (!isUuid(submissionId) || confirm !== true))) {
    return NextResponse.json({ error: 'Invalid annual submission request' }, { status: 400 });
  }
  if (action === 'submit') {
    const error = businessType === 'self-employment' ? validateAnnualSubmission(annualSubmission, taxYear)
      : validatePropertyAnnualSubmission(annualSubmission, businessType as PropertyBusinessType, taxYear);
    if (error) return NextResponse.json({ error }, { status: 400 });
  }
  try {
    const business = await pool.query(
      `SELECT id::text AS id FROM public.record_businesses
       WHERE user_id = $1 AND hmrc_business_id = $2 AND type_of_business = $3 AND is_active = true`,
      [auth.userId, businessId, businessType],
    );
    if (business.rows.length !== 1) return NextResponse.json({ error: 'Active business not found for this account' }, { status: 404 });
    const recordBusinessId = business.rows[0].id;
    const fraudHeaders = await buildFraudPreventionHeaders(clientData, request);
    const tokenResult = await getCurrentHmrcAccessToken();
    if (!tokenResult.ok) return NextResponse.json({ error: tokenResult.error }, { status: tokenResult.status });
    const token = tokenResult.accessToken;
    const path = businessType === 'self-employment' ? 'self-employment' : `property/${businessType === 'uk-property' ? 'uk' : 'foreign'}`;
    const url = `${HMRC_CONFIG.testApiUrl}/individuals/business/${path}/${nino}/${businessId}/annual/${taxYear}`;
    const headers = { Accept: `application/vnd.hmrc.${businessType === 'self-employment' ? '5.0' : '6.0'}+json`, Authorization: `Bearer ${token}`, ...fraudHeaders, 'Gov-Test-Scenario': 'STATEFUL' };
    if (action === 'reconcile') {
      const snapshotResult = await pool.query(
        `SELECT s.id::text AS "submissionId", s.period_start::text AS "fromDate", s.period_end::text AS "toDate",
                s.payload, s.outcome, s.hmrc_response->'reconciliation' AS reconciliation
         FROM public.record_submission_snapshots s
         JOIN public.record_businesses b ON b.id = s.record_business_id AND b.user_id = s.user_id
         WHERE s.user_id = $1 AND b.hmrc_business_id = $2 AND b.type_of_business = $3
           AND s.tax_year = $4
           AND (s.outcome = 'succeeded' OR (s.outcome IN ('pending', 'unknown')
             AND s.hmrc_response->'reconciliation'->>'decision' = 'received'))
         ORDER BY s.created_at DESC, s.id DESC LIMIT 1`,
        [auth.userId, businessId, businessType, taxYear],
      );
      const snapshot = snapshotResult.rows[0];
      if (!snapshot) {
        return NextResponse.json({
          reconciliation: {
            available: false,
            reason: 'No successful or checked-received quarterly submission snapshot exists for this business and tax year.',
          },
        }, { headers: { 'Cache-Control': 'private, no-store' } });
      }
      const cumulativeResponse = await fetch(
        `${HMRC_CONFIG.testApiUrl}/individuals/business/${businessType === 'self-employment' ? 'self-employment' : `property/${businessType === 'uk-property' ? 'uk' : 'foreign'}`}/${nino}/${businessId}/cumulative/${taxYear}`,
        { headers: { ...headers, Accept: businessType === 'self-employment' ? 'application/vnd.hmrc.5.0+json' : 'application/vnd.hmrc.6.0+json' }, signal: AbortSignal.timeout(60000) },
      );
      const cumulativeBody = readHmrcBody(await cumulativeResponse.text());
      if (!cumulativeResponse.ok) return hmrcErrorResponse(cumulativeResponse.status, cumulativeBody, 'annual reconciliation',
        [nino, businessId, token], cumulativeResponse.headers.get('X-CorrelationId'), markCurrentHmrcAuthorizationRequired);
      if (cumulativeResponse.status !== 200 || !isRecord(cumulativeBody)) {
        return NextResponse.json({ error: 'HMRC returned an unexpected cumulative quarterly summary.' }, { status: 502 });
      }
      let savedPayload: Record<string, unknown> | undefined;
      let savedTotals: unknown[] = [];
      if (businessType === 'self-employment') {
        const totals = await pool.query(SELF_EMPLOYMENT_QUARTERLY_TOTALS_SQL,
          [auth.userId, businessId, snapshot.fromDate, snapshot.toDate]);
        if (totals.rows[0]) {
          const mapped = mapSelfEmploymentQuarterlyRecords(totals.rows[0].recordBusinessId,
            snapshot.fromDate, snapshot.toDate, totals.rows, { startYear: Number(taxYear.slice(0, 4)), adjustments: [] });
          if (mapped.ok) savedPayload = mapped.payload;
          savedTotals = totals.rows.filter((row) => row.recordType !== null).map(({ recordType, category, recordCount, amountGbp }) =>
            ({ recordType, category, recordCount, amountGbp }));
        }
      } else {
        const totals = await pool.query(PROPERTY_QUARTERLY_TOTALS_SQL,
          [auth.userId, businessId, snapshot.fromDate, snapshot.toDate, businessType]);
        if (totals.rows[0]) {
          const mapped = mapPropertyQuarterlyRecords(totals.rows[0].recordBusinessId, businessType,
            Number(taxYear.slice(0, 4)), snapshot.fromDate, snapshot.toDate, totals.rows, []);
          if (mapped.ok) savedPayload = mapped.payload;
          savedTotals = totals.rows.filter((row) => row.recordType !== null).map(({
            recordType, category, recordCount, amountGbp, foreignPropertyId, foreignPropertyCountryCode,
          }) => ({ recordType, category, recordCount, amountGbp, foreignPropertyId, foreignPropertyCountryCode }));
        }
      }
      return NextResponse.json({
        reconciliation: {
          available: true,
          snapshot: { submissionId: snapshot.submissionId, fromDate: snapshot.fromDate, toDate: snapshot.toDate,
            outcome: snapshot.outcome, reconciliation: snapshot.reconciliation, payload: snapshot.payload },
          hmrcCumulative: cumulativeBody,
          savedTotals,
          savedPayload: savedPayload ?? null,
          hmrcVsSnapshotDeltas: reconciliationDifferences(cumulativeBody, snapshot.payload),
          savedVsSnapshotDeltas: savedPayload ? reconciliationDifferences(savedPayload, snapshot.payload) : null,
          savedVsHmrcDeltas: savedPayload ? reconciliationDifferences(savedPayload, cumulativeBody) : null,
        },
      }, { headers: { 'Cache-Control': 'private, no-store' } });
    }
    if (action === 'retrieve') {
      const response = await fetch(url, { headers, signal: AbortSignal.timeout(60000) });
      const body = readHmrcBody(await response.text());
      if (response.status === 404 && isRecord(body) && body.code === 'MATCHING_RESOURCE_NOT_FOUND') return NextResponse.json({ submission: null }, { headers: { 'Cache-Control': 'private, no-store' } });
      if (!response.ok) return hmrcErrorResponse(response.status, body, 'annual submission', [nino, businessId, token],
        response.headers.get('X-CorrelationId'), markCurrentHmrcAuthorizationRequired);
      if (response.status !== 200 || !isRecord(body)) return NextResponse.json({ error: 'HMRC returned an unexpected annual summary response.' }, { status: 502 });
      if (businessType !== 'self-employment' && !propertyAnnualResponseToSubmission(body, businessType as PropertyBusinessType, taxYear)) {
        return NextResponse.json({ error: 'HMRC returned an annual summary this app cannot safely reproduce.' }, { status: 502 });
      }
      return NextResponse.json({ submission: body }, { headers: { 'Cache-Control': 'private, no-store' } });
    }
    const slot = tryAcquireSubmissionSlot();
    if (!slot) return NextResponse.json({ error: 'Submission service is busy. Please try again.' }, { status: 503 });
    let client;
    let guard;
    try { client = await pool.connect(); guard = await pool.connect(); }
    catch (error) { client?.release(); slot(); throw error; }
    let guardTransaction = false;
    let guardBroken = false;
    let snapshotCreated = false;
    const abort = new AbortController();
    const onGuardError = () => abort.abort();
    guard.on('error', onGuardError);
    try {
      await guard.query('BEGIN'); guardTransaction = true;
      const lock = await guard.query('SELECT pg_try_advisory_xact_lock(hashtext($1), hashtext($2)) AS acquired', [auth.userId, `${businessId}:${taxYear}`]);
      if (!lock.rows[0]?.acquired) return NextResponse.json({ error: 'Another submission for this business and year is in progress' }, { status: 409 });
      const requestKey = createHash('sha256').update(JSON.stringify(canonical(businessType === 'self-employment'
        ? [nino, businessId, taxYear, annualSubmission] : [nino, businessId, taxYear, businessType, annualSubmission]))).digest('hex');
      const previous = await client.query(`SELECT outcome, request_key AS "requestKey" FROM public.record_annual_submissions WHERE id = $1 AND user_id = $2`, [submissionId, auth.userId]);
      if (previous.rows[0]) return previous.rows[0].outcome === 'succeeded' && previous.rows[0].requestKey === requestKey
        ? NextResponse.json({ success: true, submissionId, previouslySubmitted: true })
        : NextResponse.json({ error: 'This submission reference has already been used. Check its history.', submissionId }, { status: 409 });
      const unresolved = await client.query(
        `SELECT id FROM public.record_submission_snapshots WHERE user_id = $1 AND record_business_id = $2 AND tax_year = $3
         AND outcome IN ('pending', 'unknown') AND hmrc_response->'reconciliation' IS NULL
         UNION ALL SELECT id FROM public.bsas_adjustment_submissions WHERE user_id = $1 AND record_business_id = $2 AND tax_year = $3
         AND outcome IN ('pending', 'unknown') AND hmrc_response->'reconciliation' IS NULL
         UNION ALL SELECT id FROM public.record_accounting_type_submissions WHERE user_id = $1 AND record_business_id = $2 AND tax_year = $3
         AND outcome IN ('pending', 'unknown') AND hmrc_response->'reconciliation' IS NULL
         UNION ALL SELECT id FROM public.record_quarterly_type_submissions WHERE user_id = $1 AND record_business_id = $2 AND tax_year = $3
         AND outcome IN ('pending', 'unknown') AND hmrc_response->'reconciliation' IS NULL
         UNION ALL SELECT id FROM public.record_annual_submissions WHERE user_id = $1 AND record_business_id = $2 AND tax_year = $3
         AND outcome IN ('pending', 'unknown') AND hmrc_response->'reconciliation' IS NULL LIMIT 1`,
        [auth.userId, recordBusinessId, taxYear],
      );
      if (unresolved.rows[0]) return NextResponse.json({ error: 'Check and reconcile the earlier uncertain submission first.' }, { status: 409 });
      const inserted = await client.query(
        `INSERT INTO public.record_annual_submissions (id, user_id, record_business_id, tax_year, payload, request_key)
         VALUES ($1,$2,$3,$4,$5::jsonb,$6) ON CONFLICT (id) DO NOTHING RETURNING id`,
        [submissionId, auth.userId, recordBusinessId, taxYear, JSON.stringify(annualSubmission), requestKey],
      );
      if (!inserted.rows[0]) return NextResponse.json({ error: 'Submission reference already in use' }, { status: 409 });
      snapshotCreated = true;
      await guard.query('SELECT 1');
      const response = await fetch(url, { method: 'PUT', headers: { ...headers, 'Content-Type': 'application/json' },
        body: JSON.stringify(annualSubmission), signal: AbortSignal.any([abort.signal, AbortSignal.timeout(60000)]) });
      const body = readHmrcBody(await response.text());
      const outcome = response.status === (businessType === 'self-employment' ? 204 : 200) && body === undefined ? 'succeeded'
        : response.status >= 400 && response.status < 500 && response.status !== 408 ? 'failed' : 'unknown';
      const forwarded = response.status >= 400 ? await hmrcErrorResponse(response.status, body, 'annual submission', [nino, businessId, token],
        response.headers.get('X-CorrelationId'), markCurrentHmrcAuthorizationRequired) : undefined;
      const safeBody = forwarded ? await forwarded.json() : {};
      await client.query(
        `UPDATE public.record_annual_submissions SET outcome = $1, hmrc_status = $2, hmrc_correlation_id = $3,
         hmrc_response = hmrc_response || $6::jsonb, updated_at = now() WHERE id = $4 AND user_id = $5`,
        [outcome, response.status, safeHmrcCorrelationId(response.headers.get('X-CorrelationId'), [nino, businessId, token]), submissionId, auth.userId, JSON.stringify(safeBody)],
      );
      if (outcome === 'succeeded') return NextResponse.json({ success: true, submissionId });
      if (forwarded) return NextResponse.json({ ...safeBody, submissionId, outcome }, { status: response.status });
      return NextResponse.json({ error: 'The annual summary outcome is uncertain. Check HMRC and reconcile history before retrying.', submissionId }, { status: 502 });
    } catch (error) {
      if (snapshotCreated) {
        try { await client.query(`UPDATE public.record_annual_submissions SET outcome = 'unknown', updated_at = now() WHERE id = $1 AND user_id = $2 AND outcome = 'pending'`, [submissionId, auth.userId]); }
        catch { /* The pending evidence remains available for reconciliation. */ }
      }
      await logRecordRouteError('annual submission', error);
      return NextResponse.json({ error: snapshotCreated ? 'The annual summary outcome is unknown. Check HMRC and reconcile history before retrying.' : 'Unable to prepare annual submission.',
        ...(snapshotCreated && { submissionId }) }, { status: snapshotCreated ? 502 : 500 });
    } finally {
      guard.removeListener('error', onGuardError);
      if (guardTransaction) { try { await guard.query('ROLLBACK'); } catch { guardBroken = true; } }
      guard.release(guardBroken || abort.signal.aborted);
      client.release();
      slot();
    }
  } catch (error) {
    await logRecordRouteError('annual submission preparation', error);
    return NextResponse.json({ error: 'Unable to complete annual summary request' }, { status: 502 });
  }
}
