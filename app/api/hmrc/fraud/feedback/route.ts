import { NextRequest, NextResponse } from 'next/server';
import { auth0 } from '@/lib/auth0';
import { requestAppAccessToken } from '@/app/actions/requestAppAccessToken';
import { projectHmrcFeedback } from '@/app/api/utils/hmrcFeedbackProjection';
import { isRecord } from '@/app/api/utils/hmrcValidation';
import { HMRC_CONFIG } from '@/config/hmrc';
import { isHmrcFeedbackApi } from '@/lib/hmrcFeedbackApis';
import { sandboxTestToolsEnabled } from '@/lib/hmrcSandboxTools';

const MAX_RESPONSE_BYTES = 2_000_000;
const headers = { 'Cache-Control': 'private, no-store', 'X-Content-Type-Options': 'nosniff' };
const reply = (body: unknown, status: number) => NextResponse.json(body, { status, headers });

async function readLimitedJson(message: Request | Response, maximumBytes: number): Promise<unknown> {
  if (!message.body) throw new Error('Empty body');
  const reader = message.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > maximumBytes) {
        await reader.cancel();
        throw new Error('Response too large');
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }
  const combined = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    combined.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(combined));
}

export async function POST(request: NextRequest) {
  try {
    const session = await auth0.getSession();
    const email = session?.user?.email;
    const allowed = (process.env.TESTING_ALLOWED_USER_EMAILS ?? '')
      .split(',').map((entry) => entry.trim().toLowerCase()).filter(Boolean);
    if (!sandboxTestToolsEnabled() || !session?.user?.sub || session.user.email_verified !== true
      || typeof email !== 'string' || !allowed.includes(email.toLowerCase())) {
      return reply({ error: 'Forbidden' }, 403);
    }
    // JSON requests cannot be sent by a cross-origin HTML form; deny cross-site fetches too.
    const site = request.headers.get('sec-fetch-site');
    if ((site && site !== 'same-origin' && site !== 'none')
      || !/^application\/json(?:\s*;|$)/i.test(request.headers.get('content-type') ?? '')) {
      return reply({ error: 'Invalid request' }, 400);
    }
    let body: unknown;
    try {
      body = await readLimitedJson(request, 1024);
    } catch {
      return reply({ error: 'Invalid feedback API selection' }, 400);
    }
    if (!isRecord(body) || Object.keys(body).length !== 1 || !isHmrcFeedbackApi(body.api)) {
      return reply({ error: 'Invalid feedback API selection' }, 400);
    }
    const api = body.api;
    // Never use a client-supplied token, identity, network or fraud-header value.
    const token = await requestAppAccessToken();
    if (!token.ok) {
      const status = token.status >= 400 && token.status <= 599 ? token.status : 502;
      return reply({ error: 'Unable to obtain a Sandbox application token' }, status);
    }
    const url = `${HMRC_CONFIG.testApiUrl}/test/fraud-prevention-headers/${api}/validation-feedback?connectionMethod=WEB_APP_VIA_SERVER`;
    const response = await fetch(url, {
      method: 'GET',
      headers: { Accept: 'application/vnd.hmrc.1.0+json', Authorization: `Bearer ${token.tokens.access_token}` },
      cache: 'no-store',
      redirect: 'error',
      signal: AbortSignal.timeout(10_000),
    });
    if (!response.ok) {
      const status = response.status >= 400 && response.status <= 599 ? response.status : 502;
      return reply({ error: 'HMRC Sandbox feedback request failed' }, status);
    }
    if (response.status !== 200) return reply({ error: 'Unexpected Sandbox feedback response' }, 502);
    const projected = projectHmrcFeedback(api, await readLimitedJson(response, MAX_RESPONSE_BYTES));
    if (!projected) return reply({ error: 'Unexpected Sandbox feedback response' }, 502);
    return reply(projected, 200);
  } catch {
    // Neither raw HMRC responses nor exception details are logged or returned.
    return reply({ error: 'Unable to retrieve Sandbox feedback' }, 502);
  }
}
