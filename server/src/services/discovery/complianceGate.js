import mongoose from 'mongoose';
import { env } from '../../config/env.js';
import { SourceRegistry } from '../../models/SourceRegistry.js';
import { ApiError } from '../../utils/apiError.js';
import {
  isForbiddenJobHost,
  isOfficialIndianGovtHost,
  isThirdPartySarkariBlog,
  safeFetch,
} from '../../utils/ssrf.js';
import {
  detectAtsFromHtml,
  extractJsonLdJobPostings,
  extractMicrodataJobPostings,
} from './extractors.js';
import { checkRobotsPolicy } from './httpClient.js';
import { BUNDLED_300_COMPANIES } from './starterCompanies.js';

export const HARD_DENIED_HOSTS = [
  'linkedin.com',
  'naukri.com',
  'indeed.com',
  'glassdoor.com',
  'glassdoor.co.in',
  'x.com',
  'twitter.com',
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

export const OFFICIAL_INDIA_GOVT_SOURCES = [
  {
    name: 'UPSC (Union Public Service Commission)',
    host: 'upsc.gov.in',
    url: 'https://upsc.gov.in/whats-new',
    platform: 'government',
    companyIdentifier: 'https://upsc.gov.in/whats-new',
    sourceType: 'government',
    method: 'html',
    termsNote: 'Official Indian Government Commission portal (.gov.in); public notifications only.',
    rateLimit: 3000,
    attributionRequired: true,
    attributionText: 'Official source: upsc.gov.in — Verify on the official site before applying',
  },
  {
    name: 'SSC (Staff Selection Commission)',
    host: 'ssc.gov.in',
    url: 'https://ssc.gov.in/home/notice-board',
    platform: 'government',
    companyIdentifier: 'https://ssc.gov.in/home/notice-board',
    sourceType: 'government',
    method: 'html',
    termsNote: 'Official Indian Government SSC notice board (.gov.in); public notifications only.',
    rateLimit: 3000,
    attributionRequired: true,
    attributionText: 'Official source: ssc.gov.in — Verify on the official site before applying',
  },
  {
    name: 'Employment News (Govt of India)',
    host: 'employmentnews.gov.in',
    url: 'https://employmentnews.gov.in/NewEmp/MoreNews.aspx',
    platform: 'government',
    companyIdentifier: 'https://employmentnews.gov.in/NewEmp/MoreNews.aspx',
    sourceType: 'government',
    method: 'html',
    termsNote: 'Official Ministry of I&B Employment News publication (.gov.in).',
    rateLimit: 3000,
    attributionRequired: true,
    attributionText: 'Official source: employmentnews.gov.in — Verify on the official site before applying',
  },
  {
    name: 'Railway Recruitment Board (RRB Official)',
    host: 'rrbcdg.gov.in',
    url: 'https://www.rrbcdg.gov.in/',
    platform: 'government',
    companyIdentifier: 'https://www.rrbcdg.gov.in/',
    sourceType: 'government',
    method: 'html',
    termsNote: 'Official Railway Recruitment Board portal (.gov.in).',
    rateLimit: 3000,
    attributionRequired: true,
    attributionText: 'Official source: rrbcdg.gov.in — Verify on the official site before applying',
  },
  {
    name: 'IBPS (Banking Personnel Selection)',
    host: 'www.ibps.in',
    url: 'https://www.ibps.in/',
    platform: 'government',
    companyIdentifier: 'https://www.ibps.in/',
    sourceType: 'government',
    method: 'html',
    termsNote: 'Official public-sector bank recruitment body (ibps.in).',
    rateLimit: 3000,
    attributionRequired: true,
    attributionText: 'Official source: ibps.in — Verify on the official site before applying',
  },
];

export const RESTRICTED_MANUAL_ONLY_SITES = [
  {
    name: 'LinkedIn Jobs',
    host: 'linkedin.com',
    url: 'https://www.linkedin.com/jobs/',
    reason: 'LinkedIn User Agreement & robots.txt forbid automated scraping. Use safe search links or paste JD.',
  },
  {
    name: 'Naukri.com',
    host: 'naukri.com',
    url: 'https://www.naukri.com/',
    reason: 'Naukri Terms & anti-bot controls disallow automated scraping. Use safe search links or paste JD.',
  },
  {
    name: 'Indeed India',
    host: 'indeed.com',
    url: 'https://in.indeed.com/',
    reason: 'Indeed Terms prohibit automated scraping without publisher agreement. Use safe search links.',
  },
  {
    name: 'Glassdoor India',
    host: 'glassdoor.co.in',
    url: 'https://www.glassdoor.co.in/',
    reason: 'Glassdoor Terms disallow automated crawling. Use safe search links.',
  },
  {
    name: 'Wellfound (AngelList)',
    host: 'wellfound.com',
    url: 'https://wellfound.com/jobs',
    reason: 'Wellfound Terms & anti-bot protections forbid automated scraping. Use safe search links.',
  },
  {
    name: 'Instahyre',
    host: 'instahyre.com',
    url: 'https://www.instahyre.com/',
    reason: 'Instahyre requires authenticated login and disallows scraping. Use safe search links.',
  },
  {
    name: 'Internshala',
    host: 'internshala.com',
    url: 'https://internshala.com/internships/',
    reason: 'No public open API/feed; protected by login & bot checks. Use manual internship search links.',
  },
  {
    name: 'Unstop',
    host: 'unstop.com',
    url: 'https://unstop.com/jobs',
    reason: 'Protected client-rendered portal without public jobs API. Use manual search links.',
  },
  {
    name: 'X / Twitter Hiring Posts',
    host: 'x.com',
    url: 'https://x.com/search',
    reason: 'X Terms forbid unauthenticated scraping. Use manual search links.',
  },
];

export function extractHostFromInput(rawUrlOrHost = '') {
  const input = String(rawUrlOrHost || '').trim();
  if (!input) return '';
  try {
    const withProto = /^[a-z]+:\/\//i.test(input) ? input : `https://${input}`;
    return new URL(withProto).hostname.toLowerCase().replace(/^www\./, '');
  } catch {
    return input.toLowerCase().replace(/^www\./, '').split('/')[0] || '';
  }
}

export function buildManualSearchLinkForHost(host = '', { role = 'Software Engineer', city = 'Bengaluru' } = {}) {
  const cleanHost = extractHostFromInput(host);
  const qRole = encodeURIComponent(role || 'Software Engineer');
  const qCity = encodeURIComponent(city || 'India');
  if (cleanHost.includes('linkedin.com')) {
    return `https://www.linkedin.com/jobs/search/?keywords=${qRole}&location=${qCity}&f_TPR=r86400`;
  }
  if (cleanHost.includes('naukri.com')) {
    const slug = (city || 'india').toLowerCase().replace(/\s+/g, '-');
    return `https://www.naukri.com/jobs-in-${encodeURIComponent(slug)}?k=${qRole}&jobAge=1`;
  }
  if (cleanHost.includes('indeed.com')) {
    return `https://in.indeed.com/jobs?q=${qRole}&l=${qCity}&fromage=1`;
  }
  if (cleanHost.includes('glassdoor.')) {
    return `https://www.glassdoor.co.in/Job/jobs.htm?sc.keyword=${qRole}`;
  }
  if (cleanHost.includes('wellfound.com')) {
    return `https://wellfound.com/jobs?query=${encodeURIComponent(`${role} ${city}`)}`;
  }
  if (cleanHost.includes('instahyre.com')) {
    return `https://www.instahyre.com/search-jobs/?search=true&skills=${qRole}&location=${qCity}`;
  }
  if (cleanHost.includes('internshala.com')) {
    return `https://internshala.com/internships/keywords-${encodeURIComponent((role || 'software').toLowerCase())}/`;
  }
  if (cleanHost.includes('unstop.com')) {
    return `https://unstop.com/jobs?search=${qRole}`;
  }
  if (cleanHost.includes('x.com') || cleanHost.includes('twitter.com')) {
    return `https://x.com/search?q=${encodeURIComponent(`${role} ${city} hiring`)}&f=live`;
  }
  return cleanHost ? `https://${cleanHost}` : 'https://www.linkedin.com/jobs/';
}

export function isJsOnlySpaWithoutStructuredData(html = '', pageUrl = '') {
  const raw = String(html || '');
  if (!raw.trim()) return false;
  if (detectAtsFromHtml(raw, pageUrl).length > 0) return false;
  if (extractJsonLdJobPostings(raw, pageUrl, 'career_page').length > 0) return false;
  if (extractMicrodataJobPostings(raw, pageUrl, 'career_page').length > 0) return false;
  if (/<link[^>]+type=["']application\/(?:rss|atom)\+xml["']/i.test(raw)) return false;

  const strippedTextLen = raw
    .replace(/<script[\s\S]*?<\/script>/gi, '')
    .replace(/<style[\s\S]*?<\/style>/gi, '')
    .replace(/<[^>]+>/g, ' ')
    .replace(/\s+/g, ' ')
    .trim().length;

  const hasSpaMarkers =
    /<div\s+id=["'](?:root|app|__next)["'][^>]*>/i.test(raw) ||
    /window\.__NEXT_DATA__|__NUXT__|react-root|ng-version/i.test(raw);
  return hasSpaMarkers && strippedTextLen < 450;
}

/**
 * Hard pre-flight check invoked before any outbound crawler request.
 */
export async function checkRegistryBeforeOutbound(urlString) {
  if (isForbiddenJobHost(urlString)) {
    const host = extractHostFromInput(urlString);
    throw ApiError.forbidden(
      isThirdPartySarkariBlog(urlString)
        ? `Third-party job aggregator "${host}" is blocked. Only official .gov.in / .nic.in government sources are permitted.`
        : `Domain "${host}" is on JobPilot's hard denylist. Use Manual Search Links instead.`,
      'FORBIDDEN_SOURCE_DOMAIN'
    );
  }

  if (SourceRegistry.db?.readyState !== 1) return null;

  const host = extractHostFromInput(urlString);
  if (!host) return null;

  const entry = await SourceRegistry.findOne({ host }).lean().catch(() => null);
  if (!entry) return null;

  if (entry.manualLinksOnly || entry.status === 'manual_links_only') {
    throw ApiError.forbidden(
      entry.manualLinksReason || `Source "${host}" is marked manual links only.`,
      'FORBIDDEN_SOURCE_DOMAIN'
    );
  }
  if (entry.robotsAllowed === false) {
    throw ApiError.forbidden(
      `Source "${host}" disallowed by cached robots.txt policy.`,
      'ROBOTS_DISALLOWED'
    );
  }
  if (entry.status === 'disabled_after_errors' && entry.enabled === false) {
    throw ApiError.forbidden(
      entry.disabledReason || `Source "${host}" was disabled after repeated errors.`,
      'SOURCE_DISABLED'
    );
  }
  return entry;
}

/**
 * Audit a candidate India job site workflow:
 * 1) Hard denylist / third-party sarkari check
 * 2) Automated robots.txt check
 * 3) Prefer ATS/API/Feed/JSON-LD/Sitemap; classify JS-only SPAs as manual_links_only
 * 4) Record review timestamp + note in source_registry
 */
export async function auditAndRegisterIndiaSource({
  name = '',
  url = '',
  host: explicitHost = '',
  platform = 'career_page',
  companyIdentifier = '',
  sourceType = 'indian_employer',
  method = 'jsonld',
  termsNote = '',
  attributionRequired = false,
  attributionText = '',
  rateLimit = 2000,
  addedBy = 'user',
  fetchImpl = safeFetch,
  role = 'Software Engineer',
  city = 'India',
} = {}) {
  const targetUrl = String(url || '').trim();
  const host = extractHostFromInput(explicitHost || targetUrl || companyIdentifier);
  if (!host) {
    throw ApiError.badRequest('A valid URL or hostname is required.');
  }

  const now = new Date();
  if (isForbiddenJobHost(targetUrl || host)) {
    const isSarkari = isThirdPartySarkariBlog(targetUrl || host);
    const reason = isSarkari
      ? 'Third-party sarkari job blogs are forbidden to prevent copied misinformation. Use official .gov.in/.nic.in recruitment portals.'
      : `Host "${host}" is on the compliance hard denylist (ToS/anti-bot prohibit scraping).`;
    const searchLink = isSarkari
      ? 'https://employmentnews.gov.in/'
      : buildManualSearchLinkForHost(host, { role, city });

    if (SourceRegistry.db?.readyState === 1) {
      await SourceRegistry.findOneAndUpdate(
        { host, platform: isSarkari ? 'manual_only' : platform, companyIdentifier: host },
        {
          $set: {
            name: name || host,
            host,
            url: targetUrl || `https://${host}`,
            sourceType: 'manual_only',
            method: 'html',
            robotsAllowed: false,
            robotsCheckedAt: now,
            termsReviewedAt: now,
            termsNote: reason,
            manualLinksOnly: true,
            manualLinksReason: reason,
            status: 'manual_links_only',
            enabled: false,
            addedBy,
          },
        },
        { upsert: true }
      ).catch(() => {});
    }

    return {
      allowed: false,
      hardDenied: true,
      manualLinksOnly: true,
      status: 'manual_links_only',
      host,
      reason,
      searchLink,
    };
  }

  if (sourceType === 'government' && !isOfficialIndianGovtHost(targetUrl || host)) {
    throw ApiError.forbidden(
      'Government sources must be official recruitment websites (.gov.in, .nic.in, ibps.in, employmentnews.gov.in). Third-party blogs are blocked.',
      'FORBIDDEN_SOURCE_DOMAIN'
    );
  }

  let robotsAllowed = true;
  let crawlDelayMs = Math.max(2000, Number(rateLimit) || 2000);
  if (targetUrl && /^https?:\/\//i.test(targetUrl)) {
    try {
      const policy = await checkRobotsPolicy(targetUrl, {
        fetchImpl,
        allowedHosts: [],
        rateLimitMs: 0,
      });
      robotsAllowed = policy.allowed;
      crawlDelayMs = Math.max(crawlDelayMs, policy.crawlDelayMs || 0);
    } catch (err) {
      if (err instanceof ApiError && err.code?.startsWith('SSRF_')) throw err;
      robotsAllowed = true;
    }
  }

  if (!robotsAllowed) {
    const reason = `Disallowed by ${host}/robots.txt`;
    const entry =
      SourceRegistry.db?.readyState === 1
        ? await SourceRegistry.findOneAndUpdate(
            { host, platform, companyIdentifier: companyIdentifier || targetUrl || host },
            {
              $set: {
                name: name || host,
                host,
                url: targetUrl || `https://${host}`,
                sourceType,
                method,
                robotsAllowed: false,
                robotsCheckedAt: now,
                robotsCrawlDelayMs: crawlDelayMs,
                termsReviewedAt: now,
                termsNote: termsNote || reason,
                manualLinksOnly: true,
                manualLinksReason: reason,
                status: 'manual_links_only',
                enabled: false,
                addedBy,
              },
            },
            { upsert: true, new: true }
          ).lean()
        : null;

    return {
      allowed: false,
      manualLinksOnly: true,
      status: 'manual_links_only',
      host,
      reason,
      searchLink: buildManualSearchLinkForHost(host, { role, city }),
      registryEntry: entry,
    };
  }

  // Optional SPA check when auditing a plain HTML career page URL
  let detectedMethod = method;
  let detectedPlatform = platform;
  let detectedIdentifier = companyIdentifier || targetUrl || host;
  let manualLinksOnly = false;
  let manualLinksReason = '';
  let computedStatus = 'active';

  if (
    sourceType !== 'government' &&
    platform === 'career_page' &&
    targetUrl &&
    /^https?:\/\//i.test(targetUrl)
  ) {
    try {
      const pageRes = await fetchImpl(targetUrl, {
        allowedHosts: [],
        timeoutMs: 8000,
        maxBytes: 2 * 1024 * 1024,
        maxRedirects: 3,
        headers: { 'User-Agent': env.discoveryUserAgent },
      });
      const html = pageRes?.text || '';
      const atsHits = detectAtsFromHtml(html, targetUrl);
      if (atsHits.length > 0) {
        detectedPlatform = atsHits[0].platform;
        detectedIdentifier = atsHits[0].companyIdentifier;
        detectedMethod = 'api';
      } else if (extractJsonLdJobPostings(html, targetUrl, 'career_page').length > 0) {
        detectedMethod = 'jsonld';
      } else if (/<link[^>]+type=["']application\/(?:rss|atom)\+xml["']/i.test(html)) {
        detectedMethod = 'feed';
      } else if (isJsOnlySpaWithoutStructuredData(html, targetUrl)) {
        manualLinksOnly = true;
        manualLinksReason =
          'JavaScript SPA without schema.org JobPosting JSON-LD, public ATS API, RSS feed, or jobs sitemap; marked manual links only.';
        computedStatus = 'manual_links_only';
      }
    } catch {
      // Network hiccup during optional probe keeps default registration metadata cleanly
    }
  }

  if (platform === 'adzuna' && (!env.adzunaAppId || !env.adzunaAppKey)) {
    computedStatus = 'needs_key';
  }
  if (platform === 'jooble' && !env.joobleApiKey) {
    computedStatus = 'needs_key';
  }

  const finalTermsNote =
    termsNote ||
    (detectedPlatform === 'government'
      ? 'Official public government portal; verify every notification on the official URL.'
      : `Permitted via ${detectedMethod.toUpperCase()} under robots.txt check.`);

  const docData = {
    name: name || host,
    host,
    url: targetUrl || `https://${host}`,
    platform: detectedPlatform,
    companyIdentifier: detectedIdentifier,
    sourceType,
    method: detectedMethod,
    robotsAllowed: true,
    robotsCheckedAt: now,
    robotsCrawlDelayMs: crawlDelayMs,
    termsReviewedAt: now,
    termsNote: finalTermsNote,
    rateLimit: crawlDelayMs,
    attributionRequired: Boolean(attributionRequired || detectedPlatform === 'government'),
    attributionText:
      attributionText ||
      (detectedPlatform === 'government'
        ? `Official source: ${host} — Verify on the official site before applying`
        : ''),
    manualLinksOnly,
    manualLinksReason,
    status: computedStatus,
    enabled: !manualLinksOnly,
    addedBy,
  };

  const saved =
    SourceRegistry.db?.readyState === 1
      ? await SourceRegistry.findOneAndUpdate(
          { host, platform: detectedPlatform, companyIdentifier: detectedIdentifier },
          { $set: docData },
          { upsert: true, new: true }
        ).lean()
      : docData;

  return {
    allowed: !manualLinksOnly,
    manualLinksOnly,
    status: computedStatus,
    host,
    reason: manualLinksReason || finalTermsNote,
    searchLink: manualLinksOnly ? buildManualSearchLinkForHost(host, { role, city }) : '',
    registryEntry: saved,
  };
}

/**
 * Update SourceRegistry failure/403/429 counters and disable after threshold without aggressive retries.
 */
export async function recordComplianceHttpOutcome({
  host = '',
  platform = '',
  companyIdentifier = '',
  statusCode = 0,
  ok = true,
  errorCode = '',
  errorMessage = '',
} = {}) {
  if (SourceRegistry.db?.readyState !== 1 || !host) return null;

  const filter = platform
    ? { host, platform, companyIdentifier: companyIdentifier || '' }
    : { host };

  const existing = await SourceRegistry.findOne(filter).lean().catch(() => null);
  if (!existing) return null;

  const now = new Date();
  if (ok) {
    return SourceRegistry.updateOne(
      { _id: existing._id },
      {
        $set: {
          lastRunAt: now,
          lastStatusCode: statusCode || 200,
          consecutiveFailures: 0,
          consecutiveAuthRateErrors: 0,
          lastErrorReason: '',
          status:
            existing.manualLinksOnly
              ? 'manual_links_only'
              : existing.status === 'needs_key'
                ? 'needs_key'
                : 'active',
        },
      }
    ).catch(() => null);
  }

  const isAuthOrRate =
    statusCode === 403 ||
    statusCode === 429 ||
    errorCode === 'http_403' ||
    errorCode === 'http_429' ||
    errorCode === 'robots_disallowed';
  const nextFailures = (existing.consecutiveFailures || 0) + 1;
  const nextAuthRate = isAuthOrRate ? (existing.consecutiveAuthRateErrors || 0) + 1 : 0;
  const shouldDisable = nextAuthRate >= 2 || nextFailures >= 5;

  const update = {
    lastRunAt: now,
    lastStatusCode: statusCode || null,
    consecutiveFailures: nextFailures,
    consecutiveAuthRateErrors: nextAuthRate,
    lastErrorReason: errorMessage || errorCode || `HTTP ${statusCode}`,
  };

  if (shouldDisable) {
    update.enabled = false;
    update.status = errorCode === 'robots_disallowed' ? 'manual_links_only' : 'disabled_after_errors';
    if (errorCode === 'robots_disallowed') {
      update.robotsAllowed = false;
      update.manualLinksOnly = true;
      update.manualLinksReason = 'Disallowed by robots.txt';
    }
    update.disabledReason = `Auto-disabled after ${
      nextAuthRate >= 2 ? `${nextAuthRate} repeated 403/429/policy responses` : `${nextFailures} consecutive errors`
    }: ${errorMessage || errorCode}`;
  }

  return SourceRegistry.updateOne({ _id: existing._id }, { $set: update }).catch(() => null);
}

/**
 * Idempotently seed the shared `source_registry` with compliant India-first sources and restricted sites.
 */
export async function seedIndiaSourceRegistry() {
  if (SourceRegistry.db?.readyState !== 1) return { upserted: 0 };

  const now = new Date();
  const entries = [];

  // 1. Restricted / Manual-Links-Only sites
  for (const s of RESTRICTED_MANUAL_ONLY_SITES) {
    entries.push({
      name: s.name,
      host: s.host,
      url: s.url,
      platform: 'manual_only',
      companyIdentifier: s.host,
      sourceType: 'manual_only',
      method: 'html',
      robotsAllowed: false,
      robotsCheckedAt: now,
      termsReviewedAt: now,
      termsNote: s.reason,
      manualLinksOnly: true,
      manualLinksReason: s.reason,
      status: 'manual_links_only',
      enabled: false,
      addedBy: 'seed',
    });
  }

  // 2. Official Indian Government & Public-Sector recruitment portals
  for (const g of OFFICIAL_INDIA_GOVT_SOURCES) {
    entries.push({
      ...g,
      robotsAllowed: true,
      robotsCheckedAt: now,
      termsReviewedAt: now,
      status: 'active',
      enabled: true,
      addedBy: 'seed',
    });
  }

  // 3. Aggregators (India & Remote open to India) + Fresher feed
  const aggregators = [
    {
      name: 'Adzuna India Jobs API',
      host: 'api.adzuna.com',
      url: 'https://www.adzuna.in',
      platform: 'adzuna',
      companyIdentifier: '',
      sourceType: 'aggregator',
      method: 'api',
      needsKey: !env.adzunaAppId || !env.adzunaAppKey,
      attributionText: 'Data powered by Adzuna',
      termsNote: 'Official Adzuna India API (country=in); requires ADZUNA_APP_ID & ADZUNA_APP_KEY + attribution.',
    },
    {
      name: 'Jooble India Jobs API',
      host: 'jooble.org',
      url: 'https://jooble.org',
      platform: 'jooble',
      companyIdentifier: '',
      sourceType: 'aggregator',
      method: 'api',
      needsKey: !env.joobleApiKey,
      attributionText: 'Jobs aggregated by Jooble',
      termsNote: 'Official Jooble REST API; requires JOOBLE_API_KEY + attribution.',
    },
    {
      name: 'The Muse Public Jobs (India)',
      host: 'www.themuse.com',
      url: 'https://www.themuse.com/api/public/jobs',
      platform: 'themuse',
      companyIdentifier: 'india',
      sourceType: 'aggregator',
      method: 'api',
      needsKey: false,
      attributionText: 'Public jobs API by The Muse',
      termsNote: 'Official public API.',
    },
    {
      name: 'The Muse Internships (Fresher Channel)',
      host: 'www.themuse.com',
      url: 'https://www.themuse.com/api/public/jobs?level=Internship',
      platform: 'themuse',
      companyIdentifier: 'internships',
      sourceType: 'fresher_internship',
      method: 'api',
      needsKey: false,
      attributionText: 'Public jobs API by The Muse',
      termsNote: 'Official public API filtered for Internships & entry-level openings.',
    },
    {
      name: 'Arbeitnow Public Job Board',
      host: 'www.arbeitnow.com',
      url: 'https://www.arbeitnow.com/api/job-board-api',
      platform: 'arbeitnow',
      companyIdentifier: '',
      sourceType: 'aggregator',
      method: 'api',
      needsKey: false,
      attributionText: 'Jobs via Arbeitnow',
      termsNote: 'Open public JSON API.',
    },
    {
      name: 'Remotive Remote Tech Feed',
      host: 'remotive.com',
      url: 'https://remotive.com/api/remote-jobs',
      platform: 'remotive',
      companyIdentifier: '',
      sourceType: 'aggregator',
      method: 'api',
      needsKey: false,
      attributionText: 'Remote feed by Remotive',
      termsNote: 'Public remote jobs API + RSS feed with attribution.',
    },
    {
      name: 'RemoteOK Public Feed',
      host: 'remoteok.com',
      url: 'https://remoteok.com/api',
      platform: 'remoteok',
      companyIdentifier: '',
      sourceType: 'aggregator',
      method: 'api',
      needsKey: false,
      attributionText: 'Jobs via RemoteOK',
      termsNote: 'Public JSON API with attribution.',
    },
    {
      name: 'We Work Remotely RSS',
      host: 'weworkremotely.com',
      url: 'https://weworkremotely.com/remote-jobs.rss',
      platform: 'weworkremotely',
      companyIdentifier: '',
      sourceType: 'aggregator',
      method: 'feed',
      needsKey: false,
      attributionText: 'Jobs via We Work Remotely',
      termsNote: 'Public RSS feed.',
    },
    {
      name: "HN Who's Hiring (Algolia)",
      host: 'hn.algolia.com',
      url: 'https://hn.algolia.com/api/v1/',
      platform: 'hn_hiring',
      companyIdentifier: '',
      sourceType: 'aggregator',
      method: 'api',
      needsKey: false,
      attributionText: 'Hacker News via Algolia API',
      termsNote: 'Official HN Algolia search API.',
    },
  ];

  for (const ag of aggregators) {
    entries.push({
      name: ag.name,
      host: ag.host,
      url: ag.url,
      platform: ag.platform,
      companyIdentifier: ag.companyIdentifier,
      sourceType: ag.sourceType,
      method: ag.method,
      robotsAllowed: true,
      robotsCheckedAt: now,
      termsReviewedAt: now,
      termsNote: ag.termsNote,
      rateLimit: 2000,
      attributionRequired: true,
      attributionText: ag.attributionText,
      manualLinksOnly: false,
      status: ag.needsKey ? 'needs_key' : 'active',
      enabled: true,
      addedBy: 'seed',
    });
  }

  // 4. ATS Company Boards (from 300+ bundled starter catalog)
  const atsHostMap = {
    greenhouse: 'boards-api.greenhouse.io',
    lever: 'api.lever.co',
    ashby: 'api.ashbyhq.com',
    workable: 'apply.workable.com',
    smartrecruiters: 'api.smartrecruiters.com',
    recruitee: 'recruitee.com',
    teamtailor: 'teamtailor.com',
    personio: 'jobs.personio.com',
  };

  for (const co of BUNDLED_300_COMPANIES) {
    const slug = co.companyIdentifier;
    const host =
      co.platform === 'recruitee'
        ? `${slug}.recruitee.com`
        : co.platform === 'personio'
          ? `${slug}.jobs.personio.com`
          : atsHostMap[co.platform] || 'boards-api.greenhouse.io';

    entries.push({
      name: co.name || `${co.company} (${co.platform})`,
      host: host.toLowerCase(),
      url: '',
      platform: co.platform,
      companyIdentifier: slug,
      sourceType: 'ats_board',
      method: co.platform === 'teamtailor' ? 'feed' : 'api',
      robotsAllowed: true,
      robotsCheckedAt: now,
      termsReviewedAt: now,
      termsNote: `Public ${co.platform} job board endpoint.`,
      rateLimit: 2000,
      attributionRequired: false,
      manualLinksOnly: false,
      status: 'active',
      enabled: true,
      addedBy: 'seed',
    });
  }

  const ops = entries.map((e) => ({
    updateOne: {
      filter: {
        host: e.host,
        platform: e.platform,
        companyIdentifier: e.companyIdentifier || '',
      },
      update: { $setOnInsert: e },
      upsert: true,
    },
  }));

  const res = await SourceRegistry.bulkWrite(ops, { ordered: false }).catch(() => null);
  return { upserted: res?.upsertedCount || 0, totalSeeded: entries.length };
}
