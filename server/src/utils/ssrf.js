import dns from 'node:dns/promises';
import net from 'node:net';
import { ApiError } from './apiError.js';

/**
 * Check if an IPv4 address falls inside private, loopback, link-local, CGNAT, or reserved blocks.
 */
export function isPrivateOrReservedIPv4(ip) {
  const parts = ip.split('.').map(Number);
  if (parts.length !== 4 || parts.some((n) => Number.isNaN(n) || n < 0 || n > 255)) {
    return true;
  }
  const [a, b] = parts;
  if (a === 0) return true; // 0.0.0.0/8
  if (a === 10) return true; // 10.0.0.0/8
  if (a === 100 && b >= 64 && b <= 127) return true; // 100.64.0.0/10 CGNAT
  if (a === 127) return true; // 127.0.0.0/8 loopback
  if (a === 169 && b === 254) return true; // 169.254.0.0/16 link-local / cloud metadata
  if (a === 172 && b >= 16 && b <= 31) return true; // 172.16.0.0/12
  if (a === 192 && b === 168) return true; // 192.168.0.0/16
  if (a === 192 && b === 0 && parts[2] === 0) return true; // 192.0.0.0/24
  if (a >= 224) return true; // multicast & reserved
  return false;
}

/**
 * Check if an IPv4 or IPv6 address is private, loopback, link-local, or ULA.
 */
export function isBlockedIPAddress(rawIp) {
  const ip = (rawIp || '').trim().toLowerCase();
  if (!ip) return true;

  if (net.isIPv4(ip)) {
    return isPrivateOrReservedIPv4(ip);
  }

  if (net.isIPv6(ip)) {
    if (ip === '::' || ip === '::1') return true;
    // IPv4-mapped IPv6 e.g. ::ffff:127.0.0.1
    if (ip.startsWith('::ffff:')) {
      const mapped = ip.slice(7);
      if (net.isIPv4(mapped)) return isPrivateOrReservedIPv4(mapped);
    }
    if (ip.startsWith('fc') || ip.startsWith('fd')) return true; // Unique local fc00::/7
    if (ip.startsWith('fe8') || ip.startsWith('fe9') || ip.startsWith('fea') || ip.startsWith('feb')) {
      return true; // Link-local fe80::/10
    }
    if (ip.startsWith('ff')) return true; // Multicast
    return false;
  }

  return true;
}

export const FORBIDDEN_SCRAPE_DOMAINS = [
  'linkedin.com',
  'naukri.com',
  'indeed.com',
  'glassdoor.com',
  'glassdoor.co.in',
  'twitter.com',
  'x.com',
  'wellfound.com',
  'angel.co',
  'instahyre.com',
  'internshala.com',
  'unstop.com',
  'hirist.tech',
  'hirist.com',
  'cutshort.io',
  'shine.com',
  'foundit.in',
  'monsterindia.com',
  'sarkariresult.com',
  'freejobalert.com',
  'sarkariexam.com',
  'sarkarinaukri.com',
  'sarkari-naukri.info',
];

export const THIRD_PARTY_SARKARI_BLOG_HOSTS = [
  'sarkariresult.com',
  'freejobalert.com',
  'sarkariexam.com',
  'sarkarinaukri.com',
  'sarkari-naukri.info',
];

export function isOfficialIndianGovtHost(hostnameOrUrl = '') {
  let hostname = String(hostnameOrUrl || '').trim().toLowerCase();
  if (hostname.includes('://')) {
    try {
      hostname = new URL(hostname).hostname.toLowerCase();
    } catch {
      return false;
    }
  }
  hostname = hostname.replace(/^\[|\]$/g, '');
  if (!hostname) return false;
  if (
    hostname.endsWith('.gov.in') ||
    hostname.endsWith('.nic.in') ||
    hostname.endsWith('.ac.in') ||
    hostname === 'ibps.in' ||
    hostname.endsWith('.ibps.in') ||
    hostname === 'employmentnews.gov.in'
  ) {
    return true;
  }
  return false;
}

export function isThirdPartySarkariBlog(hostnameOrUrl = '') {
  let hostname = String(hostnameOrUrl || '').trim().toLowerCase();
  if (hostname.includes('://')) {
    try {
      hostname = new URL(hostname).hostname.toLowerCase();
    } catch {
      return false;
    }
  }
  hostname = hostname.replace(/^\[|\]$/g, '');
  if (!hostname) return false;
  if (isOfficialIndianGovtHost(hostname)) return false;
  return (
    THIRD_PARTY_SARKARI_BLOG_HOSTS.some((d) => hostname === d || hostname.endsWith(`.${d}`)) ||
    /\bsarkari/i.test(hostname)
  );
}

export function isForbiddenJobHost(hostnameOrUrl = '') {
  let hostname = String(hostnameOrUrl || '').trim().toLowerCase();
  if (hostname.includes('://')) {
    try {
      hostname = new URL(hostname).hostname.toLowerCase();
    } catch {
      return false;
    }
  }
  hostname = hostname.replace(/^\[|\]$/g, '');
  if (!hostname) return false;
  if (isThirdPartySarkariBlog(hostname)) return true;
  return FORBIDDEN_SCRAPE_DOMAINS.some(
    (domain) => hostname === domain || hostname.endsWith(`.${domain}`)
  );
}

function hostMatchesAllowList(hostname, allowedHosts) {
  const host = hostname.toLowerCase();
  return allowedHosts.some((entry) => {
    const allowed = entry.toLowerCase();
    if (allowed.startsWith('.')) {
      return host === allowed.slice(1) || host.endsWith(allowed);
    }
    return host === allowed;
  });
}

/**
 * Validate an outbound URL against SSRF rules:
 * - HTTPS only (unless explicitly permitted for testing)
 * - No userinfo credentials in URL
 * - Host must be in allowedHosts
 * - Reject literal private/loopback IPs and DNS records resolving to private/loopback IPs
 */
export async function validateOutboundUrl(
  urlString,
  {
    allowedHosts = [],
    allowHttp = false,
    allowForbiddenDomains = false,
    dnsLookup = dns.lookup,
    dnsLookupImpl = null,
  } = {}
) {
  const effectiveLookup = dnsLookupImpl || dnsLookup;
  let parsed;
  try {
    parsed = new URL(urlString);
  } catch {
    throw ApiError.badRequest('Invalid outbound URL.', undefined, 'SSRF_INVALID_URL');
  }

  const allowedProtocols = allowHttp ? new Set(['https:', 'http:']) : new Set(['https:']);
  if (!allowedProtocols.has(parsed.protocol)) {
    throw ApiError.forbidden('Only HTTPS outbound requests are permitted.', 'SSRF_PROTOCOL_BLOCKED');
  }

  if (parsed.username || parsed.password) {
    throw ApiError.forbidden('Credentials in outbound URLs are not allowed.', 'SSRF_AUTH_BLOCKED');
  }

  const hostname = parsed.hostname.replace(/^\[|\]$/g, '').toLowerCase();
  if (!hostname || hostname === 'localhost' || hostname.endsWith('.local')) {
    throw ApiError.forbidden('Localhost and .local destinations are blocked.', 'SSRF_LOCAL_BLOCKED');
  }

  if (net.isIP(hostname) && isBlockedIPAddress(hostname)) {
    throw ApiError.forbidden('Private or loopback IP address blocked.', 'SSRF_PRIVATE_IP_BLOCKED');
  }

  if (!allowForbiddenDomains && isForbiddenJobHost(hostname)) {
    throw ApiError.forbidden(
      `Automated scraping of "${hostname}" is not permitted by JobPilot policy. Use search links or paste the JD manually.`,
      'FORBIDDEN_SOURCE_DOMAIN'
    );
  }

  if (allowedHosts.length > 0 && !hostMatchesAllowList(hostname, allowedHosts)) {
    throw ApiError.forbidden(
      `Host "${hostname}" is not in the source allow-list.`,
      'SSRF_HOST_NOT_ALLOWED'
    );
  }

  // Resolve DNS to defend against DNS rebinding / internal domain resolution
  if (!net.isIP(hostname)) {
    let records;
    try {
      records = await effectiveLookup(hostname, { all: true });
    } catch {
      throw ApiError.badRequest(`DNS lookup failed for ${hostname}.`, undefined, 'DNS_LOOKUP_FAILED');
    }
    if (!Array.isArray(records) || records.length === 0) {
      throw ApiError.badRequest(`No DNS records found for ${hostname}.`, undefined, 'DNS_EMPTY');
    }
    for (const record of records) {
      if (isBlockedIPAddress(record.address)) {
        throw ApiError.forbidden(
          'Destination resolved to a private or loopback IP address.',
          'SSRF_DNS_PRIVATE_IP'
        );
      }
    }
  }

  return parsed;
}

/**
 * Perform an SSRF-protected fetch with timeout and response size limit.
 */
export async function safeFetch(
  urlString,
  {
    allowedHosts = [],
    timeoutMs = 10000,
    maxBytes = 3 * 1024 * 1024,
    maxRedirects = 0,
    headers = {},
    method = 'GET',
    body = undefined,
    dnsLookup = dns.lookup,
    dnsLookupImpl = null,
    fetchImpl = null,
  } = {}
) {
  const effectiveLookup = dnsLookupImpl || dnsLookup;
  const effectiveFetch = fetchImpl || fetch;
  let currentUrl = urlString;
  let currentHeaders = { ...headers };
  let response = null;

  for (let hop = 0; hop <= maxRedirects; hop += 1) {
    const parsedCurrent = await validateOutboundUrl(currentUrl, {
      allowedHosts,
      dnsLookup: effectiveLookup,
    });

    response = await effectiveFetch(currentUrl, {
      method,
      headers: currentHeaders,
      body,
      redirect: 'manual',
      signal: AbortSignal.timeout(timeoutMs),
    });

    if (response.status >= 300 && response.status < 400) {
      const location = response.headers.get('location');
      await response.body?.cancel?.().catch?.(() => {});
      if (!location || hop >= maxRedirects) {
        throw ApiError.forbidden('Too many redirects on protected outbound fetch.', 'SSRF_REDIRECT_BLOCKED');
      }
      const nextUrl = new URL(location, currentUrl).toString();
      const parsedNext = await validateOutboundUrl(nextUrl, {
        allowedHosts,
        dnsLookup: effectiveLookup,
      });
      if (parsedNext.hostname !== parsedCurrent.hostname) {
        delete currentHeaders.Authorization;
        delete currentHeaders.authorization;
        delete currentHeaders.Cookie;
        delete currentHeaders.cookie;
      }
      currentUrl = nextUrl;
      continue;
    }

    break;
  }

  const contentLength = Number(response.headers.get('content-length') || 0);
  if (contentLength > maxBytes) {
    throw ApiError.badRequest('Remote response exceeds maximum allowed size.', undefined, 'RESPONSE_TOO_LARGE');
  }

  const reader = response.body?.getReader();
  if (!reader) {
    return {
      status: response.status,
      ok: response.ok,
      headers: response.headers,
      text: '',
      buffer: Buffer.alloc(0),
    };
  }

  const chunks = [];
  let total = 0;
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > maxBytes) {
      await reader.cancel();
      throw ApiError.badRequest('Remote response stream exceeded size limit.', undefined, 'RESPONSE_TOO_LARGE');
    }
    chunks.push(Buffer.from(value));
  }

  const buffer = Buffer.concat(chunks);
  return {
    status: response.status,
    ok: response.ok,
    headers: response.headers,
    buffer,
    text: buffer.toString('utf8'),
  };
}
