import crypto from 'node:crypto';
import mongoose from 'mongoose';
import { env } from '../../config/env.js';
import { HttpCache } from '../../models/HttpCache.js';
import { SourceRegistry } from '../../models/SourceRegistry.js';
import { ApiError } from '../../utils/apiError.js';
import { isForbiddenJobHost, safeFetch } from '../../utils/ssrf.js';

const ROBOTS_CACHE = new Map();
const MEMORY_HTTP_CACHE = new Map();
const HOST_LAST_REQUEST_AT = new Map();
const HOST_LOCKS = new Map();

export const ROBOTS_TTL_MS = 24 * 60 * 60 * 1000; // Refresh robots.txt daily (24h)
export const DEFAULT_HOST_RATE_LIMIT_MS = 2000; // 1 req per 2 seconds default

export function clearHttpCaches() {
  ROBOTS_CACHE.clear();
  MEMORY_HTTP_CACHE.clear();
  HOST_LAST_REQUEST_AT.clear();
}

const defaultSleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

export function parseRobotsTxt(robotsTxt = '') {
  const rules = [];
  let crawlDelaySec = 0;
  let inRelevantBlock = false;
  let sawRuleInBlock = false;

  for (const rawLine of String(robotsTxt || '').split(/\r?\n/)) {
    const line = rawLine.split('#')[0].trim();
    if (!line) continue;

    const uaMatch = line.match(/^User-agent:\s*(.+)$/i);
    if (uaMatch) {
      if (sawRuleInBlock) {
        inRelevantBlock = false;
        sawRuleInBlock = false;
      }
      const ua = uaMatch[1].trim().toLowerCase();
      if (ua === '*' || ua.startsWith('jobpilot')) {
        inRelevantBlock = true;
      }
      continue;
    }

    if (!inRelevantBlock) continue;
    sawRuleInBlock = true;

    const disallowMatch = line.match(/^Disallow:\s*(.*)$/i);
    if (disallowMatch) {
      const pattern = disallowMatch[1].trim();
      if (pattern) rules.push({ allow: false, pattern });
      continue;
    }

    const allowMatch = line.match(/^Allow:\s*(.*)$/i);
    if (allowMatch) {
      const pattern = allowMatch[1].trim();
      if (pattern) rules.push({ allow: true, pattern });
      continue;
    }

    const delayMatch = line.match(/^Crawl-delay:\s*(\d+(?:\.\d+)?)/i);
    if (delayMatch) {
      const parsedDelay = Number(delayMatch[1]);
      if (Number.isFinite(parsedDelay) && parsedDelay > 0) {
        crawlDelaySec = Math.min(30, Math.max(crawlDelaySec, parsedDelay));
      }
    }
  }

  return { rules, crawlDelayMs: crawlDelaySec * 1000 };
}

export function isPathAllowedByRobots(robotsTxt = '', targetPath = '/') {
  if (!robotsTxt || !robotsTxt.trim()) return true;
  const { rules } = parseRobotsTxt(robotsTxt);
  let best = null;
  for (const r of rules) {
    if (targetPath.startsWith(r.pattern)) {
      if (!best || r.pattern.length >= best.pattern.length) {
        best = r;
      }
    }
  }
  return best ? best.allow : true;
}

async function runWithHostThrottle(host, minDelayMs, fn, sleepImpl = defaultSleep) {
  const prev = HOST_LOCKS.get(host) || Promise.resolve();
  let release;
  const current = new Promise((resolve) => {
    release = resolve;
  });
  HOST_LOCKS.set(host, current);

  try {
    await prev;
    if (minDelayMs > 0) {
      const last = HOST_LAST_REQUEST_AT.get(host) || 0;
      const waitMs = minDelayMs - (Date.now() - last);
      if (waitMs > 0) {
        await sleepImpl(waitMs);
      }
    }
    HOST_LAST_REQUEST_AT.set(host, Date.now());
    return await fn();
  } finally {
    release();
    if (HOST_LOCKS.get(host) === current) {
      HOST_LOCKS.delete(host);
    }
  }
}

function hashUrl(url) {
  return crypto.createHash('sha256').update(String(url)).digest('hex');
}

async function readHttpCacheEntry(url) {
  const urlHash = hashUrl(url);
  if (mongoose.connection?.readyState === 1) {
    try {
      const doc = await HttpCache.findOne({ urlHash }).lean();
      if (doc) return doc;
    } catch {
      // Fallback cleanly to memory cache
    }
  }
  return MEMORY_HTTP_CACHE.get(urlHash) || null;
}

async function writeHttpCacheEntry(url, headers) {
  const etag = headers?.get?.('etag') || headers?.etag || '';
  const lastModified = headers?.get?.('last-modified') || headers?.['last-modified'] || '';
  if (!etag && !lastModified) return;

  const urlHash = hashUrl(url);
  const entry = { urlHash, url, etag, lastModified, lastCheckedAt: new Date() };
  MEMORY_HTTP_CACHE.set(urlHash, entry);

  if (mongoose.connection?.readyState === 1) {
    await HttpCache.updateOne(
      { urlHash },
      { $set: entry },
      { upsert: true }
    ).catch(() => {});
  }
}

export async function checkRobotsPolicy(
  urlString,
  {
    fetchImpl = safeFetch,
    allowedHosts = [],
    userAgent = env.discoveryUserAgent,
    rateLimitMs = DEFAULT_HOST_RATE_LIMIT_MS,
    sleepImpl = defaultSleep,
  } = {}
) {
  const parsed = new URL(urlString);
  const origin = parsed.origin;
  const cached = ROBOTS_CACHE.get(origin);
  let robotsTxt = '';

  if (cached && cached.expiresAt > Date.now()) {
    robotsTxt = cached.text;
  } else {
    let loadedFromDb = false;
    const robotsKeyUrl = `${origin}/robots.txt#cache`;
    if (mongoose.connection?.readyState === 1) {
      const dbCached = await HttpCache.findOne({ urlHash: hashUrl(robotsKeyUrl) }).lean().catch(() => null);
      if (dbCached && dbCached.lastCheckedAt && Date.now() - new Date(dbCached.lastCheckedAt).getTime() < ROBOTS_TTL_MS) {
        robotsTxt = dbCached.etag || '';
        ROBOTS_CACHE.set(origin, { text: robotsTxt, expiresAt: new Date(dbCached.lastCheckedAt).getTime() + ROBOTS_TTL_MS });
        loadedFromDb = true;
      }
    }

    if (!loadedFromDb) {
      try {
        const res = await runWithHostThrottle(
          parsed.hostname,
          rateLimitMs,
          () =>
            fetchImpl(`${origin}/robots.txt`, {
              allowedHosts,
              timeoutMs: 5000,
              maxBytes: 256 * 1024,
              maxRedirects: 3,
              headers: { 'User-Agent': userAgent },
            }),
          sleepImpl
        );
        robotsTxt = res.ok ? res.text || '' : '';
      } catch (err) {
        if (err instanceof ApiError && (err.code?.startsWith('SSRF_') || err.code === 'FORBIDDEN_SOURCE_DOMAIN')) {
          throw err;
        }
        robotsTxt = '';
      }
      ROBOTS_CACHE.set(origin, { text: robotsTxt, expiresAt: Date.now() + ROBOTS_TTL_MS });
      if (mongoose.connection?.readyState === 1) {
        await HttpCache.updateOne(
          { urlHash: hashUrl(robotsKeyUrl) },
          {
            $set: {
              urlHash: hashUrl(robotsKeyUrl),
              url: robotsKeyUrl,
              etag: robotsTxt.slice(0, 16000),
              lastCheckedAt: new Date(),
            },
          },
          { upsert: true }
        ).catch(() => {});
      }
    }
  }

  const { crawlDelayMs } = parseRobotsTxt(robotsTxt);
  return {
    allowed: isPathAllowedByRobots(robotsTxt, parsed.pathname),
    crawlDelayMs,
  };
}

export function classifyDiscoveryError(err) {
  if (!err) return { code: 'unknown_error', message: 'Unknown error' };
  const code = err.code || '';
  const msg = String(err.message || '');
  if (code === 'ROBOTS_DISALLOWED') return { code: 'robots_disallowed', message: msg };
  if (code === 'FORBIDDEN_SOURCE_DOMAIN') return { code: 'forbidden_domain', message: msg };
  if (code.startsWith('SSRF_') || code.startsWith('DNS_')) return { code: 'ssrf_blocked', message: msg };
  if (code === 'SHAPE_CHANGED') return { code: 'shape_changed', message: msg };
  if (code === 'PARSE_FAILURE' || err instanceof SyntaxError) {
    return { code: 'parse_failure', message: msg };
  }
  if (err.name === 'TimeoutError' || /timeout|aborted/i.test(msg)) {
    return { code: 'timeout', message: msg };
  }
  if (/HTTP\s*403\b/i.test(msg) || err.httpStatus === 403) {
    return { code: 'http_403', message: msg };
  }
  if (/HTTP\s*404\b/i.test(msg) || err.httpStatus === 404) {
    return { code: 'http_404', message: msg };
  }
  if (/HTTP\s*429\b/i.test(msg) || err.httpStatus === 429) {
    return { code: 'http_429', message: msg };
  }
  return { code: 'fetch_error', message: msg || 'Discovery fetch failed' };
}

/**
 * Polite SSRF-protected fetcher with robots.txt check, per-host rate limiting (1 req / 2s default),
 * ETag / If-Modified-Since caching, and exponential backoff on 429/5xx.
 */
export async function politeFetch(
  urlString,
  {
    fetchImpl = safeFetch,
    allowedHosts = [],
    skipRobots = false,
    useCache = true,
    method = 'GET',
    body = undefined,
    headers = {},
    accept = 'application/json, application/rss+xml, application/xml, text/xml, text/html',
    userAgent = env.discoveryUserAgent,
    rateLimitMs = DEFAULT_HOST_RATE_LIMIT_MS,
    maxRetries = 2,
    baseBackoffMs = 500,
    maxBytes = 3 * 1024 * 1024,
    timeoutMs = 10000,
    maxRedirects = 3,
    sleepImpl = defaultSleep,
  } = {}
) {
  const parsed = new URL(urlString);
  if (isForbiddenJobHost(urlString)) {
    throw ApiError.forbidden(
      `Automated requests to "${parsed.hostname}" are blocked by JobPilot compliance policy.`,
      'FORBIDDEN_SOURCE_DOMAIN'
    );
  }
  if (SourceRegistry.db?.readyState === 1) {
    const cleanHost = parsed.hostname.toLowerCase().replace(/^www\./, '');
    const reg = await SourceRegistry.findOne({ host: cleanHost }).lean().catch(() => null);
    if (reg) {
      if (reg.manualLinksOnly || reg.status === 'manual_links_only') {
        throw ApiError.forbidden(
          reg.manualLinksReason || `Source "${cleanHost}" is restricted to manual search links.`,
          'FORBIDDEN_SOURCE_DOMAIN'
        );
      }
      if (reg.robotsAllowed === false) {
        throw ApiError.forbidden(
          `Blocked by source_registry robots policy for "${cleanHost}".`,
          'ROBOTS_DISALLOWED'
        );
      }
    }
  }

  let effectiveRateLimit = rateLimitMs;

  if (!skipRobots) {
    const policy = await checkRobotsPolicy(urlString, {
      fetchImpl,
      allowedHosts,
      userAgent,
      rateLimitMs,
      sleepImpl,
    });
    if (!policy.allowed) {
      throw ApiError.forbidden(`Blocked by robots.txt for ${urlString}`, 'ROBOTS_DISALLOWED');
    }
    if (policy.crawlDelayMs > effectiveRateLimit) {
      effectiveRateLimit = policy.crawlDelayMs;
    }
  }

  const reqHeaders = {
    Accept: accept,
    'User-Agent': userAgent,
    ...headers,
  };

  if (useCache && method === 'GET') {
    const cached = await readHttpCacheEntry(urlString);
    if (cached?.etag && !reqHeaders['If-None-Match']) {
      reqHeaders['If-None-Match'] = cached.etag;
    }
    if (cached?.lastModified && !reqHeaders['If-Modified-Since']) {
      reqHeaders['If-Modified-Since'] = cached.lastModified;
    }
  }

  let lastErr = null;
  for (let attempt = 0; attempt <= maxRetries; attempt += 1) {
    if (attempt > 0) {
      const delayMs = baseBackoffMs * Math.pow(2, attempt - 1);
      await sleepImpl(delayMs);
    }

    try {
      const res = await runWithHostThrottle(
        parsed.hostname,
        effectiveRateLimit,
        () =>
          fetchImpl(urlString, {
            allowedHosts,
            timeoutMs,
            maxBytes,
            maxRedirects,
            method,
            body,
            headers: reqHeaders,
          }),
        sleepImpl
      );

      if (res.status === 304) {
        return { ok: true, status: 304, notModified: true, text: '', headers: res.headers };
      }

      if (res.ok) {
        if (useCache && method === 'GET') {
          await writeHttpCacheEntry(urlString, res.headers);
        }
        return { ...res, notModified: false };
      }

      if (res.status >= 400 && res.status < 500 && res.status !== 429) {
        const err = ApiError.badRequest(
          `Source returned HTTP ${res.status}`,
          undefined,
          'SOURCE_HTTP_ERROR'
        );
        err.httpStatus = res.status;
        throw err;
      }

      if (res.status === 429 && attempt >= 1) {
        const rateErr = new Error(`Transient HTTP ${res.status}`);
        rateErr.httpStatus = res.status;
        throw rateErr;
      }

      const retryAfter = Number(res.headers?.get?.('retry-after') || 0);
      if (res.status === 429 && retryAfter > 0 && attempt < maxRetries) {
        await sleepImpl(Math.min(10000, retryAfter * 1000));
      }

      const transient = new Error(`Transient HTTP ${res.status}`);
      transient.httpStatus = res.status;
      lastErr = transient;
    } catch (err) {
      if (
        err instanceof ApiError &&
        (err.code?.startsWith('SSRF_') ||
          err.code?.startsWith('DNS_') ||
          err.code === 'FORBIDDEN_SOURCE_DOMAIN' ||
          err.code === 'ROBOTS_DISALLOWED' ||
          err.code === 'SOURCE_HTTP_ERROR' ||
          err.code === 'RESPONSE_TOO_LARGE')
      ) {
        throw err;
      }
      lastErr = err;
    }
  }

  throw lastErr || new Error('Source fetch failed after retries.');
}
