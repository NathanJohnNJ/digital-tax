import { BlockList, isIP } from 'node:net';
import { auth0 } from '@/lib/auth0';
import { buildVendorForwardedHeader } from './buildVendorForwarded';
import { buildVendorLicenseIDs } from './buildVendorLicenseIDs';
import { percentEncode } from './percentEncode';
import { buildVendorVersion } from './buildVendorVersion';
import { isFraudClientData, type FraudClientData } from './hmrcFraudValidation';

function getConfiguredHeader(request: Request, environmentVariable: string): string | undefined {
  const headerName = process.env[environmentVariable]?.trim();
  if (!headerName || !/^[!#$%&'*+.^_`|~0-9A-Za-z-]+$/.test(headerName)) return undefined;
  const value = request.headers.get(headerName)?.trim();
  return value || undefined;
}

// Reject known private, local and non-unicast ranges. This does not establish
// that an address is globally reachable or that a proxy header is trustworthy.
const nonPublicIps = new BlockList();
for (const [address, prefix] of [
  ['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8],
  ['169.254.0.0', 16], ['172.16.0.0', 12], ['192.168.0.0', 16],
  ['198.18.0.0', 15], ['224.0.0.0', 4], ['240.0.0.0', 4],
] as const) nonPublicIps.addSubnet(address, prefix, 'ipv4');
for (const [address, prefix] of [
  ['::', 128], ['::1', 128], ['fc00::', 7], ['fe80::', 10], ['ff00::', 8],
] as const) nonPublicIps.addSubnet(address, prefix, 'ipv6');

function getPublicIp(value: string | undefined): string | undefined {
  if (!value) return undefined;
  const family = isIP(value);
  if (!family || nonPublicIps.check(value, family === 4 ? 'ipv4' : 'ipv6')) return undefined;
  return value;
}

function getClientPublicPort(request: Request): string | undefined {
  const configuredPort = getConfiguredHeader(request, 'HMRC_CLIENT_PUBLIC_PORT_HEADER');
  if (!configuredPort || !/^\d{1,5}$/.test(configuredPort)) return undefined;

  const port = Number(configuredPort);
  return port >= 1 && port <= 65535 && port !== 80 && port !== 443
    ? String(port)
    : undefined;
}

export async function buildFraudPreventionHeaders(client: FraudClientData, request: Request) {
  if (!isFraudClientData(client)) {
    throw new TypeError('Invalid client fraud-prevention data');
  }
  const session = await auth0.getSession();
  const serverPublicIp = getPublicIp(process.env.SERVER_PUBLIC_IP);
  const clientPublicIp = getPublicIp(
    getConfiguredHeader(request, 'HMRC_CLIENT_PUBLIC_IP_HEADER'),
  );
  const headers: Record<string, string> = {
    'Gov-Client-Connection-Method': 'WEB_APP_VIA_SERVER',
  };
  if (process.env.APP_NAME) {
    headers['Gov-Vendor-Product-Name'] = percentEncode(process.env.APP_NAME);
    headers['Gov-Vendor-Version'] = buildVendorVersion(process.env.APP_NAME);
  }
  if (process.env.APP_NAME && process.env.LICENSE_KEY) {
    headers['Gov-Vendor-License-IDs'] = buildVendorLicenseIDs([
      { name: process.env.APP_NAME, key: process.env.LICENSE_KEY },
    ]);
  }

  const optionalClientHeaders: Array<[string, string | undefined]> = [
    ['Gov-Client-Browser-JS-User-Agent', client.browserUserAgent],
    ['Gov-Client-Device-ID', client.deviceID],
    ['Gov-Client-Screens', client.screens],
    ['Gov-Client-Timezone', client.timezone],
    ['Gov-Client-Window-Size', client.windowSize],
  ];
  for (const [name, value] of optionalClientHeaders) {
    if (value) headers[name] = value;
  }

  if (process.env.APP_NAME && (session?.user?.email || session?.user?.sub)) {
    const identifiers: string[] = [];
    if (session.user.email) {
      identifiers.push(`${percentEncode(process.env.APP_NAME)}=${percentEncode(session.user.email)}`);
    }
    if (session.user.sub) {
      identifiers.push(
        `${percentEncode(`${process.env.APP_NAME}-internal-id`)}=${percentEncode(session.user.sub)}`,
      );
    }
    headers['Gov-Client-User-IDs'] = identifiers.join('&');
  }

  if (clientPublicIp) {
    headers['Gov-Client-Public-IP'] = clientPublicIp;
    headers['Gov-Client-Public-IP-Timestamp'] = new Date().toISOString();
    const publicPort = getClientPublicPort(request);
    if (publicPort) headers['Gov-Client-Public-Port'] = publicPort;
  }

  // A configured public ingress is not evidence that a local/private request
  // actually reached it. Without a trusted public client IP the path is unknown.
  if (serverPublicIp && clientPublicIp) {
    headers['Gov-Vendor-Public-IP'] = serverPublicIp;
    headers['Gov-Vendor-Forwarded'] = buildVendorForwardedHeader(clientPublicIp, [serverPublicIp]);
  }

  return headers;
}
