import { HMRC_CONFIG } from '@/config/hmrc';
import { NextRequest, NextResponse } from 'next/server';
import {
  getCurrentHmrcAccessToken,
  markCurrentHmrcAuthorizationRequired,
} from '@/lib/hmrcTokens';
import { buildFraudPreventionHeaders } from '../../../utils/buildFraudPreventionHeaders';
import { isFraudClientData } from '../../../utils/hmrcFraudValidation';
import { hmrcErrorResponse, isValidBusinessId, isValidNino, isValidTaxYear, readHmrcBody, safeHmrcCorrelationId } from '../../../utils/hmrcValidation';

const incomeFields = ['turnover', 'other', 'taxTakenOffTradingIncome'] as const;
const expenseFields = [
  'costOfGoods',
  'paymentsToSubcontractors',
  'wagesAndStaffCosts',
  'carVanTravelExpenses',
  'premisesRunningCosts',
  'maintenanceCosts',
  'adminCosts',
  'businessEntertainmentCosts',
  'advertisingCosts',
  'interestOnBankOtherLoans',
  'financeCharges',
  'irrecoverableDebts',
  'professionalFees',
  'depreciation',
  'otherExpenses',
] as const;
const disallowableExpenseFields = expenseFields.map((field) => `${field}Disallowable`);

type NumericObject = Record<string, number>;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function readAmounts(value: unknown, fields: readonly string[]): NumericObject | undefined {
  if (!isRecord(value)) return undefined;

  const keys = Object.keys(value);
  if (keys.length !== fields.length || keys.some((key) => !fields.includes(key))) return undefined;

  const amounts: NumericObject = {};
  for (const field of fields) {
    const amount = value[field];
    if (typeof amount !== 'number' || !Number.isFinite(amount) || amount < 0 || amount > 99999999999.99) return undefined;
    if (Math.abs(amount * 100 - Math.round(amount * 100)) > 0.000001) return undefined;
    amounts[field] = amount;
  }
  return amounts;
}

function isIsoDate(value: unknown): value is string {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const parsed = new Date(`${value}T00:00:00Z`);
  return !Number.isNaN(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value;
}

function taxYearForDate(date: string) {
  const [year, month, day] = date.split('-').map(Number);
  const startYear = month > 4 || (month === 4 && day >= 6) ? year : year - 1;
  return `${startYear}-${String(startYear + 1).slice(-2)}`;
}

export async function POST(request: NextRequest) {
  let input: unknown;
  let requestAttempted = false;
  try {
    input = await request.json();
  } catch {
    return NextResponse.json({ error: 'Request body must be valid JSON' }, { status: 400 });
  }

  if (!isRecord(input)) {
    return NextResponse.json({ error: 'Request body must be a JSON object' }, { status: 400 });
  }

  const { clientData, nino, businessId, taxYear, periodStartDate, periodEndDate } = input;
  if (!isValidNino(nino)) {
    return NextResponse.json({ error: 'A valid National Insurance number is required' }, { status: 400 });
  }
  if (!isValidBusinessId(businessId)) {
    return NextResponse.json({ error: 'A valid HMRC business ID is required' }, { status: 400 });
  }
  if (!isIsoDate(periodStartDate) || !isIsoDate(periodEndDate) || periodStartDate > periodEndDate) {
    return NextResponse.json({ error: 'A valid reporting period is required' }, { status: 400 });
  }
  if (!isValidTaxYear(taxYear) || taxYear !== taxYearForDate(periodEndDate)) {
    return NextResponse.json({ error: 'The tax year does not match the reporting period' }, { status: 400 });
  }
  if (!isFraudClientData(clientData)) {
    return NextResponse.json({ error: 'Client fraud-prevention data is invalid' }, { status: 400 });
  }

  const supportsTaxTakenOffTradingIncome = Number(taxYear.slice(0, 4)) >= 2023;
  const taxYearIncomeFields = supportsTaxTakenOffTradingIncome
    ? incomeFields
    : incomeFields.slice(0, 2);
  const periodIncome = readAmounts(input.periodIncome, taxYearIncomeFields);
  if (!periodIncome) {
    const message = supportsTaxTakenOffTradingIncome
      ? 'Income must include valid turnover, other income, and tax deducted amounts'
      : 'Income must include valid turnover and other income amounts';
    return NextResponse.json({ error: message }, { status: 400 });
  }

  const rawExpenses = input.periodExpenses;
  const usesConsolidatedExpenses = isRecord(rawExpenses) && Object.keys(rawExpenses).length === 1 && 'consolidatedExpenses' in rawExpenses;
  const periodExpenses = usesConsolidatedExpenses
    ? readAmounts(rawExpenses, ['consolidatedExpenses'])
    : readAmounts(rawExpenses, expenseFields);
  if (!periodExpenses) {
    return NextResponse.json({ error: 'Expenses must contain consolidated expenses or all itemised expense categories' }, { status: 400 });
  }
  const periodDisallowableExpenses = usesConsolidatedExpenses
    ? undefined
    : readAmounts(input.periodDisallowableExpenses, disallowableExpenseFields);
  if (!usesConsolidatedExpenses && !periodDisallowableExpenses) {
    return NextResponse.json({ error: 'All disallowable expense categories must be supplied, using zero when not applicable' }, { status: 400 });
  }

  if (Number(taxYear.slice(0, 4)) >= 2025 && periodStartDate !== `${taxYear.slice(0, 4)}-04-06`) {
    return NextResponse.json({ error: 'Cumulative updates must start at the beginning of the tax year' }, { status: 400 });
  }

  const isCumulative = Number(taxYear.slice(0, 4)) >= 2025;
  const endpoint = isCumulative
    ? `/individuals/business/self-employment/${nino}/${businessId}/cumulative/${taxYear}`
    : `/individuals/business/self-employment/${nino}/${businessId}/period`;
  const payload = {
    periodDates: { periodStartDate, periodEndDate },
    periodIncome,
    periodExpenses,
    ...(periodDisallowableExpenses && { periodDisallowableExpenses }),
  };

  try {
    const fraudPreventionHeaders = await buildFraudPreventionHeaders(clientData, request);
    const tokenResult = await getCurrentHmrcAccessToken();
    if (!tokenResult.ok) {
      return NextResponse.json({ error: tokenResult.error }, { status: tokenResult.status });
    }
    const token = tokenResult.accessToken;
    requestAttempted = true;
    const hmrcResponse = await fetch(`${HMRC_CONFIG.testApiUrl}${endpoint}`, {
      method: isCumulative ? 'PUT' : 'POST',
      headers: {
        Accept: 'application/vnd.hmrc.5.0+json',
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json',
        ...fraudPreventionHeaders,
      },
      body: JSON.stringify(payload),
    });

    const responseBody = readHmrcBody(await hmrcResponse.text());

    if (!hmrcResponse.ok) {
      return await hmrcErrorResponse(
        hmrcResponse.status, responseBody, 'quarterly update submission', [nino, businessId, token],
        hmrcResponse.headers.get('X-CorrelationId'), markCurrentHmrcAuthorizationRequired,
      );
    }

    if (isCumulative
      ? hmrcResponse.status !== 204 || responseBody !== undefined
      : hmrcResponse.status !== 200 || !isRecord(responseBody) || typeof responseBody.periodId !== 'string') {
      console.error('HMRC quarterly update returned an unexpected success response', {
        status: hmrcResponse.status,
        correlationId: safeHmrcCorrelationId(hmrcResponse.headers.get('X-CorrelationId'), [nino, businessId, token]),
      });
      return NextResponse.json(
        { error: 'HMRC returned an unexpected response. Check whether the update was received before retrying.' },
        { status: 502 },
      );
    }
    return NextResponse.json({ success: true, response: responseBody }, { status: 200 });
  } catch (error) {
    console.error('HMRC quarterly update submission could not be completed', {
      errorName: error instanceof Error ? error.name : 'UnknownError',
    });
    return NextResponse.json({
      error: requestAttempted
        ? 'The quarterly update outcome is unknown. Check whether HMRC received it before retrying.'
        : 'Unable to reach HMRC',
    }, { status: 502 });
  }
}