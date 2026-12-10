import { isRecord } from './hmrcValidation';
import type { HmrcFeedbackApi } from '@/lib/hmrcFeedbackApis';

const HEADER_NAMES = new Set([
  'gov-client-connection-method', 'gov-client-browser-js-user-agent', 'gov-client-device-id',
  'gov-client-multi-factor', 'gov-client-public-ip', 'gov-client-public-ip-timestamp',
  'gov-client-public-port', 'gov-client-screens', 'gov-client-timezone', 'gov-client-user-ids',
  'gov-client-window-size', 'gov-vendor-forwarded', 'gov-vendor-license-ids',
  'gov-vendor-product-name', 'gov-vendor-public-ip', 'gov-vendor-version',
  'gov-test-scenario',
]);
const REQUEST_CODES = new Set(['VALID_HEADERS', 'INVALID_HEADERS', 'POTENTIALLY_INVALID_HEADERS', 'NO_HEADERS']);
const HEADER_CODES = new Set(['VALID_HEADER', 'INVALID_HEADER', 'POTENTIALLY_INVALID_HEADER',
  'MISSING_HEADER', 'EMPTY_HEADER', 'UNEXPECTED_HEADER', 'TEST_SCENARIO_HEADER']);
const CROSS_CODES = new Set(['VALID_HEADERS', 'INVALID_HEADERS']);
const METHODS = new Set(['GET', 'POST', 'PUT', 'DELETE', 'PATCH']);

// Output labels are fixed strings, never derived from path components.
const ENDPOINTS: Record<HmrcFeedbackApi, Array<[RegExp, string]>> = {
  'business-details-mtd': [
    [/^\/individuals\/business\/details\/[^/]+\/list$/, 'Business list'],
    [/^\/individuals\/business\/details\/[^/]+\/[^/]+\/[^/]+\/accounting-type$/, 'Accounting type'],
    [/^\/individuals\/business\/details\/[^/]+\/[^/]+\/[^/]+$/, 'Quarterly period type update'],
    [/^\/individuals\/business\/details\/[^/]+\/[^/]+$/, 'Business details'],
  ],
  'obligations-mtd': [
    [/^\/obligations\/details\/[^/]+\/income-and-expenditure$/, 'Quarterly obligations'],
    [/^\/obligations\/details\/[^/]+\/crystallisation$/, 'Year-end obligations'],
  ],
  'self-employment-business-mtd': [
    [/^\/individuals\/business\/self-employment\/[^/]+\/[^/]+\/cumulative\/[^/]+$/, 'Self-employment cumulative update'],
    [/^\/individuals\/business\/self-employment\/[^/]+\/[^/]+\/annual\/[^/]+$/, 'Self-employment annual submission'],
    [/^\/individuals\/business\/self-employment\/[^/]+\/[^/]+\/period(?:\/[^/]+){0,2}$/, 'Self-employment period update'],
  ],
  'property-business-mtd': [
    [/^\/individuals\/business\/property\/uk\/[^/]+\/[^/]+\/cumulative\/[^/]+$/, 'UK property cumulative update'],
    [/^\/individuals\/business\/property\/foreign\/[^/]+\/[^/]+\/cumulative\/[^/]+$/, 'Foreign property cumulative update'],
    [/^\/individuals\/business\/property\/uk\/[^/]+\/[^/]+\/annual\/[^/]+$/, 'UK property annual submission'],
    [/^\/individuals\/business\/property\/foreign\/[^/]+\/[^/]+\/annual\/[^/]+$/, 'Foreign property annual submission'],
    [/^\/individuals\/business\/property\/foreign\/[^/]+\/[^/]+\/details\/[^/]+$/, 'Foreign property details'],
  ],
  'business-source-adjustable-summary-mtd': [
    [/^\/individuals\/self-assessment\/adjustable-summary\/[^/]+\/trigger$/, 'Generate BSAS'],
    [/^\/individuals\/self-assessment\/adjustable-summary\/[^/]+\/[^/]+$/, 'List BSAS'],
    [/^\/individuals\/self-assessment\/adjustable-summary\/[^/]+\/(?:self-employment|uk-property|foreign-property)\/[^/]+\/adjust\/[^/]+$/, 'Submit BSAS adjustment'],
    [/^\/individuals\/self-assessment\/adjustable-summary\/[^/]+\/(?:self-employment|uk-property|foreign-property)\/[^/]+\/[^/]+$/, 'Retrieve BSAS'],
  ],
};

function fixedCode(value: unknown, allowed: Set<string>): string {
  return typeof value === 'string' && allowed.has(value) ? value : 'UNKNOWN';
}
function headerName(value: unknown): string {
  return typeof value === 'string' && HEADER_NAMES.has(value.toLowerCase()) ? value.toLowerCase() : 'unknown';
}
function messages(value: unknown): value is string[] {
  return Array.isArray(value) && value.length <= 100 && value.every((item) => typeof item === 'string');
}
function endpointLabel(api: HmrcFeedbackApi, path: string): string {
  const pathname = path.split('?')[0];
  return ENDPOINTS[api].find(([pattern]) => pattern.test(pathname))?.[1] ?? 'Other endpoint';
}

// Fail closed for malformed containers. Free-text content and values are never copied.
export function projectHmrcFeedback(api: HmrcFeedbackApi, value: unknown) {
  if (!isRecord(value) || !Array.isArray(value.requests) || value.requests.length > 500) return undefined;
  const requests = [];
  for (const request of value.requests) {
    if (!isRecord(request) || typeof request.path !== 'string' || typeof request.method !== 'string'
      || typeof request.requestTimestamp !== 'string' || Number.isNaN(Date.parse(request.requestTimestamp))
      || typeof request.code !== 'string' || !Array.isArray(request.headers) || request.headers.length > 100
      || !Array.isArray(request.crossValidation) || request.crossValidation.length > 100) return undefined;
    const headers = [];
    for (const item of request.headers) {
      if (!isRecord(item) || typeof item.header !== 'string' || typeof item.code !== 'string'
        || !messages(item.errors) || !messages(item.warnings)) return undefined;
      const code = fixedCode(item.code, HEADER_CODES);
      if (code !== 'VALID_HEADER' || item.errors.length || item.warnings.length) {
        headers.push({ header: headerName(item.header), code, errors: item.errors.length, warnings: item.warnings.length });
      }
    }
    const crossValidation = [];
    for (const item of request.crossValidation) {
      if (!isRecord(item) || !Array.isArray(item.headers) || item.headers.length > 100
        || item.headers.some((name: unknown) => typeof name !== 'string')
        || typeof item.code !== 'string' || !messages(item.errors)) return undefined;
      const code = fixedCode(item.code, CROSS_CODES);
      if (code !== 'VALID_HEADERS' || item.errors.length) {
        crossValidation.push({ headers: item.headers.map(headerName), code, errors: item.errors.length });
      }
    }
    requests.push({
      endpoint: endpointLabel(api, request.path),
      method: fixedCode(request.method, METHODS),
      code: fixedCode(request.code, REQUEST_CODES),
      headers,
      crossValidation,
    });
  }
  return { requests };
}
