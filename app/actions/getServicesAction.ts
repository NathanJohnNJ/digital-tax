'use server'

import { HMRC_CONFIG } from "@/config/hmrc";
import { cookies } from 'next/headers';
import { auth0 } from '@/lib/auth0';
import { requestAppAccessToken } from './requestAppAccessToken';
import { sandboxTestToolsEnabled } from '@/lib/hmrcSandboxTools';
import { getSafeHmrcError } from '@/app/api/utils/hmrcValidation';

export type ServiceItem = {
  key: string;
  name: string;
  allowedUserTypes: string[];
};

export type ServicesActionResult =
  | { ok: true; services: ServiceItem[] }
  | { ok: false; status: number; error: string };

const testingAllowedEmailsValue = process.env.TESTING_ALLOWED_USER_EMAILS;
const allowedTestingEmails = testingAllowedEmailsValue
  ? testingAllowedEmailsValue
      .split(',')
      .map((email) => email.trim().toLowerCase())
      .filter(Boolean)
  : [];

if (process.env.NODE_ENV !== 'production' && testingAllowedEmailsValue === undefined) {
  throw new Error('TESTING_ALLOWED_USER_EMAILS is required in non-production environments.');
}

export async function getServicesAction(): Promise<ServicesActionResult> {
  const session = await auth0.getSession();
  const userEmail = session?.user?.email?.toLowerCase();

  if (!sandboxTestToolsEnabled() || !userEmail || !allowedTestingEmails.includes(userEmail)) {
    return { ok: false, status: 403, error: 'Forbidden' };
  }

  const cookieStore = await cookies();
  let token: string | undefined;

  if(!cookieStore.has('application_access_token')){ 
    const tokenResult = await requestAppAccessToken();
    if (!tokenResult.ok) {
      console.error('Failed to fetch HMRC Sandbox application token', { status: tokenResult.status });
      return {
        ok: false,
        status: tokenResult.status,
        error: getSafeHmrcError(tokenResult.body, [HMRC_CONFIG.clientId, HMRC_CONFIG.clientSecret]).error,
      };
    }

    const isSecureCookie = process.env.NODE_ENV !== "development";
    const options = {
      httpOnly: true,
      maxAge: tokenResult.tokens.expires_in,
      secure: isSecureCookie
    };
    cookieStore.set('application_access_token', tokenResult.tokens.access_token, options);
    token = tokenResult.tokens.access_token;
  } else {
    token = cookieStore.get('application_access_token')?.value;
  }

  if (!token) {
    return { ok: false, status: 401, error: 'Missing application access token' };
  }

  let res: Response;
  try {
    res = await fetch(`${HMRC_CONFIG.testApiUrl}/create-test-user/services`, {
      method: "GET",
      headers: {
        "Accept": "application/vnd.hmrc.1.0+json",
        "Content-Type": "application/json",
        "Authorization": `Bearer ${token}`
      }
    });
  } catch (error) {
    console.error('HMRC Sandbox services request failed', {
      errorName: error instanceof Error ? error.name : 'UnknownError',
    });
    return { ok: false, status: 502, error: 'Unable to reach HMRC Sandbox' };
  }

  if (!res.ok) {
    console.error('HMRC Sandbox services request failed', { status: res.status });
    return { ok: false, status: res.status, error: `Services request failed with status ${res.status}` };
  }

  try{
    const response = await res.json();
    const services = Array.isArray(response) ? response as ServiceItem[] : [];
    if (!Array.isArray(response)) {
      console.error('HMRC Sandbox services returned an invalid success response', { status: res.status });
      return { ok: false, status: 500, error: 'Unexpected services response format' };
    }
    return { ok: true, services };
  }catch{
    console.error('Unable to parse HMRC Sandbox services response');
    return { ok: false, status: 500, error: 'Unable to parse services response' };
  }
}
