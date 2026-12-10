import mongoose from 'mongoose';
import { DiscoveryUserRun } from '../models/DiscoveryUserRun.js';
import { Source } from '../models/Source.js';
import { DiscoveredJob } from '../models/DiscoveredJob.js';
import { PublicJob } from '../models/PublicJob.js';
import { UserJob } from '../models/UserJob.js';
import { Profile } from '../models/Profile.js';
import { Resume } from '../models/Resume.js';
import { DealbreakerConfig } from '../models/DealbreakerConfig.js';
import { User } from '../models/User.js';
import { ApiError } from '../utils/apiError.js';
import { decryptDataKey } from '../utils/encryption.js';
import { logger } from '../utils/logger.js';
import { safeFetch } from '../utils/ssrf.js';
import {
  canonicalizeJobUrl,
  computeCanonicalUrlHash,
  computeJdFingerprint,
} from './duplicateDetector.js';
import {
  compareResumeToJd,
  containsTerm,
  containsTermWithAliases,
  extractJdKeywords,
} from './resumeTailor.js';
import { evaluateShouldIApply } from './applyVerdict.js';
import { analyzeJobQualityFlags } from './jobQualityFlags.js';
import {
  decryptDiscoveredJobDoc,
  decryptProfileDoc,
  decryptResumeDoc,
  encryptDiscoveredJobFields,
  inferDiscoveredJobTaxonomy,
} from './fieldCrypto.js';
import {
  BUNDLED_AGGREGATOR_SEEDS,
  BUNDLED_COMPANY_SEEDS,
  BUNDLED_GOVERNMENT_SEEDS,
  PRIORITY_STARTER_COMPANIES,
  syncSharedCompaniesCatalog,
} from './discovery/companyDiscovery.js';
import { seedIndiaSourceRegistry } from './discovery/complianceGate.js';
import { detectScamSignals } from './discovery/scamDetector.js';
import { discoverFromAdapter } from './discovery/adapters.js';
import { runSingleSourceDiscovery } from './discovery/engine.js';
import { DEFAULT_HOST_RATE_LIMIT_MS } from './discovery/httpClient.js';
import { classifyJobLocationTier } from './discovery/locationEligibility.js';
import { scoreJobAgainstRoleProfile } from './discovery/matchingEngine.js';
import { getOrGenerateRoleProfile } from './discovery/roleProfileService.js';
import { saveJobsBatch } from './storage/saveJobService.js';
import { upsertUserJobForSharedJob } from './storage/userJobRepository.js';

export { inferDiscoveredJobTaxonomy };

export const ALLOWED_DISCOVERY_HOSTS = [
  'boards-api.greenhouse.io',
  'api.lever.co',
  'api.ashbyhq.com',
  'apply.workable.com',
  'api.smartrecruiters.com',
  '.recruitee.com',
  '.teamtailor.com',
  '.jobs.personio.com',
  '.jobs.personio.de',
  'api.adzuna.com',
  'jooble.org',
  'remoteok.com',
  'www.remoteok.com',
  'remotive.com',
  'www.remotive.com',
  'weworkremotely.com',
  'www.weworkremotely.com',
  'hn.algolia.com',
  'www.arbeitnow.com',
  'arbeitnow.com',
  'jobicy.com',
  'www.jobicy.com',
  'www.themuse.com',
  'themuse.com',
  'himalayas.app',
  'www.himalayas.app',
  'www.workingnomads.com',
  'workingnomads.com',
  '.gov.in',
  '.nic.in',
  '.ac.in',
  'ibps.in',
  'www.ibps.in',
];

export const DEFAULT_STARTER_SOURCES = [
  ...BUNDLED_AGGREGATOR_SEEDS.map((s) => ({ ...s, schedule: 'every_6h' })),
  ...BUNDLED_GOVERNMENT_SEEDS.map((s) => ({ ...s, schedule: 'daily' })),
  ...BUNDLED_COMPANY_SEEDS.map((s) => ({ ...s, schedule: 'every_6h' })),
];

export const MAX_JOBS_PER_SOURCE_RUN = 50;

export async function syncMissingStarterSources(userId) {
  const existing = await Source.find({ userId }).lean();
  const existingKeys = new Set(existing.map((s) => `${s.platform}:${s.companyIdentifier || ''}`));
  const toCreate = DEFAULT_STARTER_SOURCES.filter(
    (s) => !existingKeys.has(`${s.platform}:${s.companyIdentifier || ''}`)
  ).map((s) => ({
    userId,
    ...s,
    keywords: [],
    locations: [],
    enabled: true,
  }));

  if (toCreate.length > 0) {
    await Source.insertMany(toCreate, { ordered: false }).catch((err) => {
      if (err?.code !== 11000 && !err?.writeErrors?.every((e) => e.code === 11000)) {
        logger.warn({ err: err.message, userId: String(userId) }, '[discovery] syncMissingStarterSources partial warning');
      }
    });
  }
  await syncSharedCompaniesCatalog(BUNDLED_COMPANY_SEEDS, 'seed').catch(() => {});
  await seedIndiaSourceRegistry().catch(() => {});
  return toCreate.length;
}

export function normalizeCompanySlug(rawInput = '') {
  const trimmed = String(rawInput || '').trim();
  if (!trimmed) return '';
  if (/^https?:\/\//i.test(trimmed)) {
    try {
      const parsed = new URL(trimmed);
      const segments = parsed.pathname.split('/').filter(Boolean);
      const ignore = new Set(['v1', 'boards', 'v0', 'postings', 'posting-api', 'job-board', 'api', 'widget', 'accounts', 'jobs']);
      const meaningful = segments.find((s) => !ignore.has(s.toLowerCase()));
      return (meaningful || segments[0] || '').trim();
    } catch {
      return trimmed;
    }
  }
  return trimmed;
}

const ROBOTS_CACHE = new Map();
const ROBOTS_CACHE_TTL_MS = 30 * 60 * 1000;

function decodeNumericEntity(rawCodePoint, radix) {
  const cp = Number.parseInt(rawCodePoint, radix);
  if (!Number.isFinite(cp) || cp < 0x20 || cp > 0x10ffff || (cp >= 0xd800 && cp <= 0xdfff)) {
    return ' ';
  }
  return String.fromCodePoint(cp);
}

export function stripHtmlTags(raw = '') {
  return String(raw || '')
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&#x([0-9a-f]+);/gi, (_, hex) => decodeNumericEntity(hex, 16))
    .replace(/&#(\d+);/g, (_, dec) => decodeNumericEntity(dec, 10))
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&apos;/gi, "'")
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * Evaluate robots.txt rules for User-agent: * or JobPilot.
 */
export function isPathAllowedByRobots(robotsTxt = '', targetPath = '/') {
  if (!robotsTxt || !robotsTxt.trim()) return true;

  const lines = robotsTxt.split(/\r?\n/);
  const rules = [];
  let inRelevantBlock = false;
  let sawAnyRuleInBlock = false;

  for (const rawLine of lines) {
    const line = rawLine.split('#')[0].trim();
    if (!line) continue;

    const uaMatch = line.match(/^User-agent:\s*(.+)$/i);
    if (uaMatch) {
      if (sawAnyRuleInBlock) {
        inRelevantBlock = false;
        sawAnyRuleInBlock = false;
      }
      const agent = uaMatch[1].trim().toLowerCase();
      if (agent === '*' || agent === 'jobpilot') {
        inRelevantBlock = true;
      }
      continue;
    }

    if (!inRelevantBlock) continue;
    sawAnyRuleInBlock = true;

    const disallowMatch = line.match(/^Disallow:\s*(.*)$/i);
    if (disallowMatch) {
      const pathPattern = disallowMatch[1].trim();
      if (pathPattern) rules.push({ allow: false, pattern: pathPattern });
      continue;
    }

    const allowMatch = line.match(/^Allow:\s*(.*)$/i);
    if (allowMatch) {
      const pathPattern = allowMatch[1].trim();
      if (pathPattern) rules.push({ allow: true, pattern: pathPattern });
    }
  }

  let bestRule = null;
  for (const r of rules) {
    if (targetPath.startsWith(r.pattern)) {
      if (!bestRule || r.pattern.length >= bestRule.pattern.length) {
        bestRule = r;
      }
    }
  }

  return bestRule ? bestRule.allow : true;
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

export async function checkRobotsAllowed(urlString, { fetchImpl = safeFetch } = {}) {
  const parsed = new URL(urlString);
  const origin = parsed.origin;
  const cached = ROBOTS_CACHE.get(origin);
  let robotsTxt = '';

  if (cached && cached.expiresAt > Date.now()) {
    robotsTxt = cached.text;
  } else {
    try {
      const res = await fetchImpl(`${origin}/robots.txt`, {
        allowedHosts: ALLOWED_DISCOVERY_HOSTS,
        timeoutMs: 5000,
        maxBytes: 256 * 1024,
        maxRedirects: 2,
        headers: { 'User-Agent': 'JobPilot/1.0 (+personal-job-search)' },
      });
      robotsTxt = res.ok ? res.text : '';
    } catch {
      robotsTxt = '';
    }
    ROBOTS_CACHE.set(origin, { text: robotsTxt, expiresAt: Date.now() + ROBOTS_CACHE_TTL_MS });
  }

  return isPathAllowedByRobots(robotsTxt, parsed.pathname);
}

/**
 * Fetch a public discovery feed while respecting robots.txt, rate delays, SSRF rules, and retries.
 */
export async function fetchDiscoveryUrl(
  urlString,
  { fetchImpl = safeFetch, maxRetries = 2, baseDelayMs = 300, skipRobots = false } = {}
) {
  if (!skipRobots) {
    const allowed = await checkRobotsAllowed(urlString, { fetchImpl });
    if (!allowed) {
      throw ApiError.forbidden(`Blocked by robots.txt for ${urlString}`, 'ROBOTS_DISALLOWED');
    }
  }

  let lastErr;
  for (let attempt = 0; attempt <= maxRetries; attempt += 1) {
    if (attempt > 0) {
      await sleep(baseDelayMs * attempt);
    }
    try {
      const res = await fetchImpl(urlString, {
        allowedHosts: ALLOWED_DISCOVERY_HOSTS,
        timeoutMs: 18000,
        maxBytes: 12 * 1024 * 1024,
        maxRedirects: 2,
        headers: {
          Accept: 'application/json, application/rss+xml, application/xml, text/xml',
          'User-Agent': 'JobPilot/1.0 (+personal-job-search)',
        },
      });

      if (res.ok) return res;

      // Do not retry permanent 4xx errors other than 429
      if (res.status >= 400 && res.status < 500 && res.status !== 429) {
        throw ApiError.badRequest(
          `Source returned HTTP ${res.status}`,
          undefined,
          'SOURCE_HTTP_ERROR'
        );
      }

      lastErr = new Error(`Transient HTTP ${res.status}`);
    } catch (err) {
      if (err instanceof ApiError && err.code?.startsWith('SSRF_')) throw err;
      if (err instanceof ApiError && err.code === 'SOURCE_HTTP_ERROR') throw err;
      lastErr = err;
    }
  }

  throw lastErr || new Error('Source fetch failed after retries.');
}

// --- Public API / Feed Normalizers ---

export function parseGreenhouseJobs(json, companySlug) {
  const list = Array.isArray(json?.jobs) ? json.jobs : [];
  return list.map((j) => ({
    platform: 'greenhouse',
    company: json?.meta?.name || companySlug,
    title: j.title || 'Untitled Role',
    link: j.absolute_url || '',
    location: j.location?.name || '',
    description: stripHtmlTags(j.content || ''),
    postedDate: j.updated_at ? new Date(j.updated_at) : null,
    salaryRangeText: '',
  }));
}

export function parseLeverJobs(json, companySlug) {
  const list = Array.isArray(json) ? json : [];
  return list.map((j) => {
    const rawLoc = j.categories?.location || '';
    const wp = String(j.workplaceType || '').toLowerCase();
    const wpLabel =
      wp === 'on-site' || wp === 'onsite'
        ? 'Onsite / WFO'
        : wp === 'hybrid'
          ? 'Hybrid'
          : wp === 'remote'
            ? 'Remote'
            : '';
    const location =
      wpLabel && !rawLoc.toLowerCase().includes(wpLabel.toLowerCase().split(' ')[0])
        ? [rawLoc, wpLabel].filter(Boolean).join(' · ')
        : rawLoc || wpLabel;

    return {
      platform: 'lever',
      company: companySlug,
      title: j.text || 'Untitled Role',
      link: j.hostedUrl || j.applyUrl || '',
      location,
      workplaceType: j.workplaceType || '',
      commitment: j.categories?.commitment || '',
      description: stripHtmlTags(j.descriptionPlain || j.description || ''),
      postedDate: j.createdAt ? new Date(j.createdAt) : null,
      salaryRangeText: j.salaryRange
        ? `${j.salaryRange.min || ''}-${j.salaryRange.max || ''} ${j.salaryRange.currency || ''}`.trim()
        : '',
    };
  });
}

export function parseAshbyJobs(json, companySlug) {
  const list = Array.isArray(json?.jobs)
    ? json.jobs
    : Array.isArray(json?.jobPostings)
      ? json.jobPostings
      : [];
  return list.map((j) => ({
    platform: 'ashby',
    company: j.organizationName || companySlug,
    title: j.title || 'Untitled Role',
    link: j.jobUrl || j.applyUrl || '',
    location: j.location || j.locationName || (j.isRemote ? 'Remote' : ''),
    workplaceType: j.workplaceType || (j.isRemote ? 'remote' : ''),
    employmentType: j.employmentType || '',
    description: stripHtmlTags(j.descriptionPlain || j.descriptionHtml || ''),
    postedDate: j.publishedAt ? new Date(j.publishedAt) : null,
    salaryRangeText: j.compensation?.compensationTierSummary || '',
  }));
}

export function parseWorkableJobs(json, companySlug) {
  const list = Array.isArray(json?.jobs) ? json.jobs : [];
  return list.map((j) => ({
    platform: 'workable',
    company: json?.name || companySlug,
    title: j.title || 'Untitled Role',
    link: j.url || j.shortlink || '',
    location: [j.city, j.state, j.country].filter(Boolean).join(', ') || (j.telecommuting ? 'Remote' : ''),
    description: stripHtmlTags(j.description || j.requirements || ''),
    postedDate: j.published_on ? new Date(j.published_on) : null,
    salaryRangeText: '',
  }));
}

export function parseRemoteOkJobs(json) {
  const list = Array.isArray(json) ? json : [];
  return list
    .filter((item) => item && item.id && item.position)
    .map((j) => ({
      platform: 'remoteok',
      company: j.company || 'RemoteOK Company',
      title: j.position || 'Untitled Role',
      link: j.url || (j.slug ? `https://remoteok.com/remote-jobs/${j.slug}` : ''),
      location: j.location || 'Remote',
      description: stripHtmlTags(j.description || ''),
      postedDate: j.date ? new Date(j.date) : null,
      salaryRangeText:
        j.salary_min || j.salary_max ? `$${j.salary_min || '?'} - $${j.salary_max || '?'}` : '',
    }));
}

export function parseRemotiveJobs(json) {
  const list = Array.isArray(json?.jobs) ? json.jobs : [];
  return list.map((j) => ({
    platform: 'remotive',
    company: j.company_name || 'Remotive Company',
    title: j.title || 'Untitled Role',
    link: j.url || '',
    location: j.candidate_required_location || 'Remote',
    description: stripHtmlTags(j.description || ''),
    postedDate: j.publication_date ? new Date(j.publication_date) : null,
    salaryRangeText: j.salary || '',
  }));
}

function extractRssItems(xml = '') {
  const items = [];
  const itemMatches = String(xml || '').matchAll(/<item>([\s\S]*?)<\/item>/gi);
  for (const match of itemMatches) {
    const block = match[1];
    const readTag = (tag) => {
      const m = block.match(
        new RegExp(`<${tag}[^>]*>(?:<!\\[CDATA\\[)?([\\s\\S]*?)(?:\\]\\]>)?<\\/${tag}>`, 'i')
      );
      return m ? m[1].trim() : '';
    };
    items.push({
      rawTitle: stripHtmlTags(readTag('title')),
      link: stripHtmlTags(readTag('link')),
      description: stripHtmlTags(readTag('description')),
      pubDate: readTag('pubDate'),
      companyTag: stripHtmlTags(readTag('company') || readTag('dc:creator')),
      locationTag: stripHtmlTags(readTag('location') || readTag('region')),
    });
  }
  return items;
}

export function parseRemotiveRss(xml = '') {
  const items = [];
  for (const row of extractRssItems(xml)) {
    if (!row.link || !row.rawTitle) continue;
    const colonIdx = row.rawTitle.indexOf(':');
    const atMatch = row.rawTitle.match(/^(.+?)\s+at\s+([^|(-]+)$/i);
    const descCompany = row.description.match(/\bCompany:\s*([^\n|•]{2,60})/i);

    let company = row.companyTag || '';
    let title = row.rawTitle;
    if (!company && colonIdx > 0 && colonIdx < 45) {
      company = row.rawTitle.slice(0, colonIdx).trim();
      title = row.rawTitle.slice(colonIdx + 1).trim();
    } else if (!company && atMatch) {
      title = atMatch[1].trim();
      company = atMatch[2].trim();
    } else if (!company && descCompany) {
      company = descCompany[1].trim();
    }

    items.push({
      platform: 'remotive',
      company: company || 'Remotive',
      title: title || row.rawTitle,
      link: row.link,
      location: row.locationTag || 'Remote',
      description: row.description,
      postedDate: row.pubDate ? new Date(row.pubDate) : null,
      salaryRangeText: '',
    });
  }
  return items;
}

export function parseWeWorkRemotelyRss(xml = '') {
  const items = [];
  for (const row of extractRssItems(xml)) {
    const colonIdx = row.rawTitle.indexOf(':');
    const company = colonIdx > 0 ? row.rawTitle.slice(0, colonIdx).trim() : row.companyTag || 'WeWorkRemotely';
    const title = colonIdx > 0 ? row.rawTitle.slice(colonIdx + 1).trim() : row.rawTitle;

    if (row.link && title) {
      items.push({
        platform: 'weworkremotely',
        company,
        title,
        link: row.link,
        location: row.locationTag || 'Remote',
        description: row.description,
        postedDate: row.pubDate ? new Date(row.pubDate) : null,
        salaryRangeText: '',
      });
    }
  }
  return items;
}

export function parseHnHiringComments(storyJson) {
  const children = Array.isArray(storyJson?.children) ? storyJson.children : [];
  const results = [];
  for (const comment of children) {
    if (!comment?.text) continue;
    const plain = stripHtmlTags(comment.text);
    const firstLine = plain.split(/\s+\|\s+|\n/)[0] || '';
    const company = firstLine.slice(0, 80).trim() || 'HN Who Is Hiring';
    const urlMatch = plain.match(/https?:\/\/[^\s)>,]+/i);

    results.push({
      platform: 'hn_hiring',
      company,
      title: plain.slice(0, 110),
      link: urlMatch ? urlMatch[0] : `https://news.ycombinator.com/item?id=${comment.id}`,
      location: /\bremote\b/i.test(plain) ? 'Remote' : '',
      description: plain,
      postedDate: comment.created_at ? new Date(comment.created_at) : null,
      salaryRangeText: '',
    });
  }
  return results;
}

export function parseArbeitnowJobs(json) {
  const list = Array.isArray(json?.data) ? json.data : [];
  return list.map((j) => ({
    platform: 'arbeitnow',
    company: j.company_name || 'Arbeitnow Company',
    title: j.title || 'Untitled Role',
    link: j.url || '',
    location: j.location || (j.remote ? 'Remote' : ''),
    description: stripHtmlTags(j.description || ''),
    postedDate: j.created_at ? new Date(Number(j.created_at) * 1000) : null,
    salaryRangeText: '',
  }));
}

export function parseJobicyJobs(json) {
  const list = Array.isArray(json?.jobs) ? json.jobs : [];
  return list.map((j) => ({
    platform: 'jobicy',
    company: j.companyName || 'Jobicy Company',
    title: j.jobTitle || 'Untitled Role',
    link: j.url || '',
    location: j.jobGeo || 'Remote',
    description: stripHtmlTags(j.jobDescription || j.jobExcerpt || ''),
    postedDate: j.pubDate ? new Date(j.pubDate) : null,
    salaryRangeText:
      j.annualSalaryMin || j.annualSalaryMax
        ? `${j.salaryCurrency || 'USD'} ${j.annualSalaryMin || '?'} - ${j.annualSalaryMax || '?'}`
        : '',
  }));
}

export function parseTheMuseJobs(json) {
  const list = Array.isArray(json?.results) ? json.results : [];
  return list.map((j) => ({
    platform: 'themuse',
    company: j.company?.name || 'The Muse Company',
    title: j.name || 'Untitled Role',
    link: j.refs?.landing_page || '',
    location:
      Array.isArray(j.locations) && j.locations.length > 0
        ? j.locations.map((l) => l.name).filter(Boolean).join(', ')
        : 'Remote / Flexible',
    description: stripHtmlTags(j.contents || ''),
    postedDate: j.publication_date ? new Date(j.publication_date) : null,
    salaryRangeText: '',
  }));
}

export function parseHimalayasJobs(json) {
  const list = Array.isArray(json)
    ? json
    : Array.isArray(json?.jobs)
      ? json.jobs
      : [];
  return list.map((j) => {
    const locs = Array.isArray(j.locationRestrictions)
      ? j.locationRestrictions
          .map((loc) => (typeof loc === 'string' ? loc : loc?.name || loc?.alpha2 || ''))
          .filter(Boolean)
      : [];
    const pubRaw = Number(j.pubDate);
    const pubMs = Number.isFinite(pubRaw) && pubRaw > 0 ? (pubRaw < 1e12 ? pubRaw * 1000 : pubRaw) : 0;
    const hasSalary = j.minSalary != null || j.maxSalary != null;
    const salaryRangeText = hasSalary
      ? `${j.currency || 'USD'} ${j.minSalary ?? '?'} - ${j.maxSalary ?? '?'}${j.salaryPeriod ? ` / ${j.salaryPeriod}` : ''}`
      : '';

    return {
      platform: 'himalayas',
      company: j.companyName || 'Himalayas Company',
      title: j.title || 'Untitled Role',
      link: j.applicationLink || j.guid || '',
      location: locs.length > 0 ? locs.join(', ') : 'Worldwide Remote',
      description: stripHtmlTags(j.description || j.excerpt || ''),
      postedDate: pubMs > 0 ? new Date(pubMs) : null,
      salaryRangeText,
    };
  });
}

export function parseWorkingNomadsJobs(json) {
  const list = Array.isArray(json)
    ? json
    : Array.isArray(json?.jobs)
      ? json.jobs
      : [];
  return list.map((j) => ({
    platform: 'workingnomads',
    company: j.company_name || j.company || 'Working Nomads Company',
    title: j.title || j.job_title || 'Untitled Role',
    link: j.apply_url || j.application_url || j.url || j.job_url || '',
    location: j.location || j.region || 'Remote',
    description: stripHtmlTags(j.description || ''),
    postedDate: j.pub_date || j.date_posted ? new Date(j.pub_date || j.date_posted) : null,
    salaryRangeText: '',
  }));
}

/**
 * Fetch and normalize jobs for a single Source configuration.
 */
export async function fetchJobsForSource(source, { fetchImpl = safeFetch, skipRobots = false } = {}) {
  const cleanSlug = normalizeCompanySlug(source.companyIdentifier || '');
  const slug = encodeURIComponent(cleanSlug);

  switch (source.platform) {
    case 'greenhouse': {
      if (!slug) throw ApiError.badRequest('Greenhouse board slug is required.');
      const res = await fetchDiscoveryUrl(
        `https://boards-api.greenhouse.io/v1/boards/${slug}/jobs?content=true`,
        { fetchImpl, skipRobots }
      );
      return parseGreenhouseJobs(JSON.parse(res.text), source.companyIdentifier);
    }
    case 'lever': {
      if (!slug) throw ApiError.badRequest('Lever company slug is required.');
      const res = await fetchDiscoveryUrl(`https://api.lever.co/v0/postings/${slug}?mode=json`, {
        fetchImpl,
        skipRobots,
      });
      return parseLeverJobs(JSON.parse(res.text), source.companyIdentifier);
    }
    case 'ashby': {
      if (!slug) throw ApiError.badRequest('Ashby job board slug is required.');
      const res = await fetchDiscoveryUrl(
        `https://api.ashbyhq.com/posting-api/job-board/${slug}`,
        { fetchImpl, skipRobots }
      );
      return parseAshbyJobs(JSON.parse(res.text), source.companyIdentifier);
    }
    case 'workable': {
      if (!slug) throw ApiError.badRequest('Workable company slug is required.');
      const res = await fetchDiscoveryUrl(
        `https://apply.workable.com/api/v1/widget/accounts/${slug}`,
        { fetchImpl, skipRobots }
      );
      return parseWorkableJobs(JSON.parse(res.text), source.companyIdentifier);
    }
    case 'remoteok': {
      const res = await fetchDiscoveryUrl('https://remoteok.com/api', { fetchImpl, skipRobots });
      return parseRemoteOkJobs(JSON.parse(res.text));
    }
    case 'remotive': {
      const kw = source.keywords?.[0] ? `?search=${encodeURIComponent(source.keywords[0])}` : '';
      const apiUrl = `https://remotive.com/api/remote-jobs${kw}`;
      const canHitApi = skipRobots || (await checkRobotsAllowed(apiUrl, { fetchImpl }));
      if (canHitApi) {
        try {
          const res = await fetchDiscoveryUrl(apiUrl, { fetchImpl, skipRobots: true });
          return parseRemotiveJobs(JSON.parse(res.text));
        } catch (err) {
          if (err instanceof ApiError && err.code?.startsWith('SSRF_')) throw err;
        }
      }
      const rssRes = await fetchDiscoveryUrl('https://remotive.com/remote-jobs/feed', {
        fetchImpl,
        skipRobots,
      });
      return parseRemotiveRss(rssRes.text);
    }
    case 'weworkremotely': {
      const res = await fetchDiscoveryUrl('https://weworkremotely.com/remote-jobs.rss', {
        fetchImpl,
        skipRobots,
      });
      return parseWeWorkRemotelyRss(res.text);
    }
    case 'hn_hiring': {
      const searchRes = await fetchDiscoveryUrl(
        'https://hn.algolia.com/api/v1/search_by_date?tags=ask_hn&query=who%20is%20hiring&hitsPerPage=5',
        { fetchImpl, skipRobots }
      );
      const searchJson = JSON.parse(searchRes.text);
      const latestStory = (searchJson?.hits || []).find((h) =>
        /who\s+is\s+hiring/i.test(h.title || '')
      );
      if (!latestStory?.objectID) return [];
      const itemRes = await fetchDiscoveryUrl(
        `https://hn.algolia.com/api/v1/items/${latestStory.objectID}`,
        { fetchImpl, skipRobots }
      );
      return parseHnHiringComments(JSON.parse(itemRes.text));
    }
    case 'arbeitnow': {
      const res = await fetchDiscoveryUrl('https://www.arbeitnow.com/api/job-board-api', {
        fetchImpl,
        skipRobots,
      });
      return parseArbeitnowJobs(JSON.parse(res.text));
    }
    case 'jobicy': {
      const res = await fetchDiscoveryUrl('https://jobicy.com/api/v2/remote-jobs?count=50', {
        fetchImpl,
        skipRobots,
      });
      return parseJobicyJobs(JSON.parse(res.text));
    }
    case 'themuse': {
      const hint = String(source.companyIdentifier || '').trim();
      const params = new URLSearchParams({ page: '1' });
      if (/^internships?$/i.test(hint)) {
        params.set('category', 'Software Engineering');
        params.set('level', 'Internship');
      } else if (/^india$/i.test(hint)) {
        params.set('location', 'Bengaluru, India');
      } else if (hint.includes('=')) {
        const extra = new URLSearchParams(hint);
        for (const [k, v] of extra.entries()) {
          if (k && v) params.set(k, v);
        }
      } else {
        params.set('category', 'Software Engineering');
      }
      const res = await fetchDiscoveryUrl(
        `https://www.themuse.com/api/public/jobs?${params.toString()}`,
        { fetchImpl, skipRobots }
      );
      return parseTheMuseJobs(JSON.parse(res.text));
    }
    case 'himalayas': {
      const res = await fetchDiscoveryUrl('https://himalayas.app/jobs/api?limit=50', {
        fetchImpl,
        skipRobots,
      });
      return parseHimalayasJobs(JSON.parse(res.text));
    }
    case 'workingnomads': {
      const res = await fetchDiscoveryUrl('https://www.workingnomads.com/api/exposed_jobs/', {
        fetchImpl,
        skipRobots,
      });
      return parseWorkingNomadsJobs(JSON.parse(res.text));
    }
    default:
      throw ApiError.badRequest(`Unsupported discovery platform: ${source.platform}`);
  }
}

const ROLE_TITLE_STOPWORDS = new Set([
  'the',
  'and',
  'for',
  'with',
  'from',
  'into',
  'senior',
  'sr',
  'junior',
  'jr',
  'lead',
  'staff',
  'principal',
  'fresher',
  'entry',
  'level',
  'intern',
  'internship',
  'associate',
  'trainee',
  'apprentice',
  'developer',
  'engineer',
  'specialist',
  'coordinator',
  'manager',
  'director',
  'head',
  'chief',
  'officer',
  'remote',
  'hybrid',
  'onsite',
]);

const GENERIC_QUERY_FILLER = new Set([
  'job',
  'jobs',
  'role',
  'roles',
  'position',
  'positions',
  'opening',
  'openings',
  'work',
  'career',
]);

const OFF_DOMAIN_ROLE_GROUPS = [
  {
    name: 'sales',
    titlePattern:
      /\b(account executive|sales development|business development|\bsdr\b|\bbdr\b|inside sales|enterprise sales|field sales|account manager|customer success|client partner|sales representative|revenue operations)\b/i,
    candidateKeepPattern:
      /\b(account executive|sales development|business development|\bsdr\b|\bbdr\b|quota|crm|salesforce|hubspot|cold calling|lead generation|customer success)\b/i,
  },
  {
    name: 'hr',
    titlePattern:
      /\b(recruiter|talent acquisition|human resources|\bhr\b|people operations|people partner|sourcer|staffing)\b/i,
    candidateKeepPattern:
      /\b(recruiter|talent acquisition|human resources|\bhrbp\b|people operations|sourcing|applicant tracking)\b/i,
  },
  {
    name: 'finance_legal',
    titlePattern:
      /\b(accountant|accounting|bookkeeper|payroll|tax\s+(?:manager|specialist|analyst)|auditor|financial controller|paralegal|legal counsel|attorney|general counsel|compliance officer)\b/i,
    candidateKeepPattern:
      /\b(cpa|chartered accountant|accounting|bookkeeping|payroll|gaap|ifrs|auditor|paralegal|attorney|legal counsel)\b/i,
  },
  {
    name: 'marketing_content',
    titlePattern:
      /\b(copywriter|content writer|social media|brand marketing|growth marketing|performance marketing|seo\s+(?:specialist|manager)|public relations|\bpr\s+manager\b|community manager|event marketing)\b/i,
    candidateKeepPattern:
      /\b(copywriting|content marketing|social media marketing|brand marketing|seo|sem|google ads|meta ads|campaign management)\b/i,
  },
  {
    name: 'healthcare_trades',
    titlePattern:
      /\b(registered nurse|\brn\b|pharmacist|physician|therapist|medical assistant|truck driver|delivery driver|warehouse|forklift|mechanic|electrician|plumber|housekeeping|barista|chef)\b/i,
    candidateKeepPattern:
      /\b(nursing|\brn\b|pharmacy|clinical|cdl|truck driver|warehouse|hvac|electrical|culinary)\b/i,
  },
];

export function buildCandidateSearchSignals({
  masterResumeText = '',
  masterResumeStructured = null,
  profile = {},
} = {}) {
  const resumeText = String(masterResumeText || '').trim();
  const structuredSkills = Array.isArray(masterResumeStructured?.skills)
    ? masterResumeStructured.skills
    : [];
  const profileSkills = Array.isArray(profile?.skills) ? profile.skills : [];

  const skillMap = new Map();
  const addSkill = (s) => {
    const clean = String(s || '').trim();
    if (!clean || clean.length > 42) return;
    const key = clean.toLowerCase();
    if (!skillMap.has(key)) skillMap.set(key, clean);
  };

  for (const s of profileSkills) addSkill(s);
  for (const s of structuredSkills) addSkill(s);

  // Extract technical/domain terms mentioned in the uploaded Master Resume text
  if (resumeText) {
    for (const kw of extractJdKeywords(resumeText, 40)) {
      addSkill(kw);
    }
  }

  const candidateSkills = Array.from(skillMap.values());

  const roleText = [
    profile?.currentTitle || '',
    profile?.education || '',
    masterResumeStructured?.sections?.header || '',
    masterResumeStructured?.sections?.summary || '',
    resumeText.split('\n').slice(0, 12).join(' '),
  ]
    .filter(Boolean)
    .join(' ')
    .toLowerCase();

  const roleTermsSet = new Set();
  const compoundRoles = [
    'full stack',
    'fullstack',
    'front end',
    'frontend',
    'back end',
    'backend',
    'software',
    'web',
    'mobile',
    'android',
    'ios',
    'data',
    'machine learning',
    'deep learning',
    'artificial intelligence',
    'devops',
    'cloud',
    'security',
    'cybersecurity',
    'product',
    'design',
    'ui/ux',
    'quality assurance',
    'automation',
    'embedded',
    'systems',
    'blockchain',
  ];
  for (const phrase of compoundRoles) {
    if (containsTerm(roleText, phrase)) {
      roleTermsSet.add(phrase);
    }
  }

  const titleTokens = String(profile?.currentTitle || '')
    .toLowerCase()
    .replace(/[^a-z0-9.+#/-]+/g, ' ')
    .split(/\s+/)
    .map((w) => w.trim())
    .filter((w) => w.length >= 2 && !ROLE_TITLE_STOPWORDS.has(w));
  for (const tok of titleTokens) {
    roleTermsSet.add(tok);
  }

  if (
    candidateSkills.length > 0 &&
    /\b(b\.?tech|b\.?e\.?|bca|mca|computer science|software)\b/i.test(roleText)
  ) {
    roleTermsSet.add('software');
  }

  const candidateRoleTerms = Array.from(roleTermsSet);
  const candidateCorpus = [
    resumeText,
    candidateSkills.join(', '),
    profile?.currentTitle || '',
    profile?.education || '',
  ]
    .filter(Boolean)
    .join('\n');

  const hasCandidateContext =
    candidateSkills.length > 0 || candidateRoleTerms.length > 0 || resumeText.length >= 25;

  return {
    candidateSkills,
    candidateRoleTerms,
    candidateCorpus,
    candidateCorpusLower: candidateCorpus.toLowerCase(),
    hasCandidateContext,
  };
}

export function scoreJobRelevanceForCandidate({ job = {}, candidateSignals } = {}) {
  const title = String(job.title || '');
  const description = String(job.description || '');
  const jdCombined = `${title}\n${description}`;
  const titleLower = title.toLowerCase();
  const jdLower = jdCombined.toLowerCase();

  if (!candidateSignals?.hasCandidateContext) {
    return {
      matchScore: 0,
      matchedSkills: [],
      titleMatches: [],
      domainMismatch: false,
      isRelevant: true,
    };
  }

  const matchedSkills = [];
  let titleSkillMatches = 0;
  for (const skill of candidateSignals.candidateSkills) {
    if (containsTermWithAliases(jdLower, skill)) {
      matchedSkills.push(skill);
      if (containsTermWithAliases(titleLower, skill)) {
        titleSkillMatches += 1;
      }
    }
  }

  const titleRoleMatches = [];
  for (const term of candidateSignals.candidateRoleTerms) {
    if (containsTermWithAliases(titleLower, term)) {
      titleRoleMatches.push(term);
    }
  }

  let domainMismatch = false;
  for (const grp of OFF_DOMAIN_ROLE_GROUPS) {
    if (
      grp.titlePattern.test(title) &&
      !grp.candidateKeepPattern.test(candidateSignals.candidateCorpusLower) &&
      matchedSkills.length < 2
    ) {
      domainMismatch = true;
      break;
    }
  }

  const cmp = compareResumeToJd({
    resumeText: candidateSignals.candidateCorpus,
    profileSkills: candidateSignals.candidateSkills,
    jdText: jdCombined,
  });

  if (domainMismatch) {
    return {
      matchScore: Math.min(12, Math.round((cmp.matchScore || 0) * 0.25)),
      matchedSkills,
      titleMatches: titleRoleMatches,
      domainMismatch: true,
      isRelevant: false,
    };
  }

  const totalOverlapSignals = matchedSkills.length + titleSkillMatches + titleRoleMatches.length;

  let matchScore = 0;
  if (totalOverlapSignals === 0 && cmp.matchedKeywords.length <= 1) {
    matchScore = cmp.matchedKeywords.length === 1 ? 10 : 0;
  } else {
    const skillDenom = Math.min(6, Math.max(2, candidateSignals.candidateSkills.length || 3));
    const skillPoints =
      candidateSignals.candidateSkills.length > 0
        ? Math.min(55, Math.round((matchedSkills.length / skillDenom) * 55))
        : Math.round((cmp.matchScore || 0) * 0.5);
    const titleBonus = Math.min(20, titleSkillMatches * 10 + titleRoleMatches.length * 8);
    const jdPoints = Math.round((cmp.matchScore || 0) * 0.35);

    if (matchedSkills.length === 0 && titleRoleMatches.length === 0) {
      matchScore = Math.min(45, cmp.matchScore || 0);
    } else {
      matchScore = Math.min(100, Math.max(18, skillPoints + jdPoints + titleBonus));
    }
  }

  return {
    matchScore,
    matchedSkills,
    titleMatches: titleRoleMatches,
    domainMismatch: false,
    isRelevant:
      matchScore >= 20 &&
      (matchedSkills.length > 0 || titleRoleMatches.length > 0 || cmp.matchedKeywords.length >= 2),
  };
}

function evaluateKeywordQuery(job, kwLower = []) {
  if (!kwLower || kwLower.length === 0) {
    return { matched: true, hits: 0, titleHits: 0 };
  }
  const titleLower = String(job.title || '').toLowerCase();
  const searchBlob = `${titleLower} ${String(job.company || '').toLowerCase()} ${String(job.description || '').toLowerCase()}`;
  let hits = 0;
  let titleHits = 0;

  for (const rawKw of kwLower) {
    const kw = rawKw.trim();
    if (!kw) continue;

    if (containsTermWithAliases(searchBlob, kw)) {
      hits += 1;
      if (containsTermWithAliases(titleLower, kw)) titleHits += 1;
      continue;
    }

    const parts = kw
      .split(/\s+/)
      .map((w) => w.trim())
      .filter((w) => w.length >= 2 && !GENERIC_QUERY_FILLER.has(w));
    if (parts.length > 1 && parts.every((part) => containsTermWithAliases(searchBlob, part))) {
      hits += 1;
      if (parts.some((part) => containsTermWithAliases(titleLower, part))) titleHits += 1;
    }
  }

  return { matched: hits > 0, hits, titleHits };
}

/**
 * Filter raw discovered jobs by keywords & locations, dedupe by canonical URL,
 * score against Master Resume & Profile, evaluate verdict, and attach quality flags.
 */
export function filterDedupeAndScoreJobs({
  rawJobs = [],
  keywords = [],
  locations = [],
  masterResumeText = '',
  masterResumeStructured = null,
  profile = {},
  dealbreakers = {},
  onlyRelevant = false,
  minMatchScore = 0,
  now = new Date(),
}) {
  const kwLower = keywords.map((k) => String(k || '').trim().toLowerCase()).filter(Boolean);
  const locLower = locations.map((l) => String(l || '').trim().toLowerCase()).filter(Boolean);
  const seenUrls = new Set();
  const fpCounts = new Map();

  const candidateSignals = buildCandidateSearchSignals({
    masterResumeText,
    masterResumeStructured,
    profile,
  });

  for (const job of rawJobs) {
    const fp = computeJdFingerprint(job.description || '');
    if (fp) fpCounts.set(fp, (fpCounts.get(fp) || 0) + 1);
  }

  const processed = [];
  for (const job of rawJobs) {
    if (!job.link) continue;
    const canonicalUrl = canonicalizeJobUrl(job.link);
    const urlHash = computeCanonicalUrlHash(canonicalUrl);
    if (!urlHash || seenUrls.has(urlHash)) continue;

    const kwEval = evaluateKeywordQuery(job, kwLower);
    if (!kwEval.matched) {
      continue;
    }

    const jobLoc = `${job.location || ''} ${job.title || ''}`.toLowerCase();
    if (
      locLower.length > 0 &&
      !locLower.some((loc) => containsTerm(jobLoc, loc) || jobLoc.includes(loc))
    ) {
      continue;
    }

    seenUrls.add(urlHash);
    const jdFingerprint = computeJdFingerprint(job.description || '');
    const repostCount = jdFingerprint ? fpCounts.get(jdFingerprint) || 1 : 1;

    const qualityFlags = analyzeJobQualityFlags({
      description: job.description,
      postedDate: job.postedDate,
      salaryRangeText: job.salaryRangeText,
      repostCount,
      now,
    });

    const relevance = scoreJobRelevanceForCandidate({ job, candidateSignals });

    if (onlyRelevant && candidateSignals.hasCandidateContext) {
      if (kwLower.length === 0) {
        if (!relevance.isRelevant || relevance.matchScore < Math.max(minMatchScore, 20)) {
          continue;
        }
      } else if (
        relevance.domainMismatch &&
        !OFF_DOMAIN_ROLE_GROUPS.some((g) => kwLower.some((k) => g.titlePattern.test(k)))
      ) {
        continue;
      } else if (minMatchScore > 0 && relevance.matchScore < minMatchScore) {
        continue;
      }
    } else if (minMatchScore > 0 && relevance.matchScore < minMatchScore) {
      continue;
    }

    const verdictRes = evaluateShouldIApply({
      job: {
        company: job.company,
        title: job.title,
        location: job.location,
        salaryRangeText: job.salaryRangeText,
        jdText: job.description,
        postedDate: job.postedDate,
        matchScore: relevance.matchScore,
      },
      profile,
      masterResumeText: candidateSignals.candidateCorpus || masterResumeText,
      dealbreakers,
      qualityFlags,
      now,
    });

    const taxonomy = inferDiscoveredJobTaxonomy({
      title: job.title,
      location: job.location,
      description: job.description,
      commitment: job.commitment,
      employmentType: job.employmentType,
      workplaceType: job.workplaceType,
    });

    processed.push({
      ...job,
      workMode: taxonomy.workMode,
      jobType: taxonomy.jobType,
      region: taxonomy.region,
      canonicalUrl,
      canonicalUrlHash: urlHash,
      jdFingerprint,
      repostCount,
      matchScore: relevance.matchScore,
      matchedSkills: relevance.matchedSkills.slice(0, 8),
      keywordHits: kwEval.hits,
      titleKeywordHits: kwEval.titleHits,
      verdict: verdictRes.verdict,
      verdictReasons: verdictRes.topReasons,
      qualityFlags,
    });
  }

  processed.sort((a, b) => {
    if (kwLower.length > 0) {
      const titleHitDiff = (b.titleKeywordHits || 0) - (a.titleKeywordHits || 0);
      if (titleHitDiff !== 0) return titleHitDiff;
      const kwDiff = (b.keywordHits || 0) - (a.keywordHits || 0);
      if (kwDiff !== 0) return kwDiff;
    }
    const scoreDiff = b.matchScore - a.matchScore;
    if (scoreDiff !== 0) return scoreDiff;
    const aTime = a.postedDate ? new Date(a.postedDate).getTime() : 0;
    const bTime = b.postedDate ? new Date(b.postedDate).getTime() : 0;
    return bTime - aTime;
  });
  return processed;
}

const AGGREGATOR_PLATFORMS = new Set([
  'arbeitnow',
  'himalayas',
  'jobicy',
  'themuse',
  'workingnomads',
  'remotive',
  'remoteok',
  'weworkremotely',
  'hn_hiring',
  'adzuna',
  'jooble',
]);

function orderAndInterleaveSources(sourceDocs = []) {
  const aggregators = [];
  const indiaOrManual = [];
  const atsByPlatform = new Map();

  for (const s of sourceDocs) {
    const plat = String(s.platform || '').toLowerCase();
    const label = `${s.name || ''} ${s.companyIdentifier || ''}`.toLowerCase();
    if (AGGREGATOR_PLATFORMS.has(plat)) {
      aggregators.push(s);
    } else if (s.origin === 'manual' || s.origin === 'discovered' || /\bindia\b/.test(label)) {
      indiaOrManual.push(s);
    } else {
      if (!atsByPlatform.has(plat)) atsByPlatform.set(plat, []);
      atsByPlatform.get(plat).push(s);
    }
  }

  const interleaved = [...aggregators, ...indiaOrManual];
  const buckets = Array.from(atsByPlatform.values());
  let idx = 0;
  while (buckets.some((b) => idx < b.length)) {
    for (const bucket of buckets) {
      if (idx < bucket.length) interleaved.push(bucket[idx]);
    }
    idx += 1;
  }
  return interleaved;
}

/**
 * Run discovery for all enabled sources of a specific user and store normalized jobs in MongoDB.
 */
export async function runDiscoveryForUser({
  userId,
  sourceIds = null,
  includeStarterPresets = false,
  fetchImpl = safeFetch,
  delayMs = 300,
  sourceTimeoutMs = 30000,
  maxSources = 0,
  onBatchComplete = null,
}) {
  const user = await User.findById(userId).select('+dataKeyCiphertext').lean();
  if (!user) throw ApiError.notFound('User not found.');
  const dek = decryptDataKey(user.dataKeyCiphertext);

  if (includeStarterPresets && (!Array.isArray(sourceIds) || sourceIds.length === 0)) {
    await syncMissingStarterSources(userId);
  }

  let [sourceDocs, profileDoc, masterDoc, dealbreakers, roleProfile] = await Promise.all([
    Source.find({
      userId,
      enabled: true,
      ...(Array.isArray(sourceIds) && sourceIds.length > 0 ? { _id: { $in: sourceIds } } : {}),
    }),
    Profile.findOne({ userId }).lean(),
    Resume.findOne({ userId, isMaster: true }).lean(),
    DealbreakerConfig.findOne({ userId }).lean(),
    getOrGenerateRoleProfile({ userId, userDek: dek, useAiSynonyms: false }),
  ]);

  // Auto-provision default open public feeds on first "Run Discovery Now" click if user has zero sources
  if (sourceDocs.length === 0 && (!Array.isArray(sourceIds) || sourceIds.length === 0)) {
    const existingTotal = await Source.countDocuments({ userId });
    if (existingTotal === 0) {
      await syncMissingStarterSources(userId);
      sourceDocs = await Source.find({ userId, enabled: true });
    }
  }

  // Sort oldest-checked first within priority tiers so repeated runs rotate cleanly over 300+ companies
  sourceDocs.sort((a, b) => {
    const aTime = a.lastRunAt ? new Date(a.lastRunAt).getTime() : 0;
    const bTime = b.lastRunAt ? new Date(b.lastRunAt).getTime() : 0;
    return aTime - bTime;
  });

  let orderedSources = orderAndInterleaveSources(sourceDocs);
  if (maxSources > 0 && orderedSources.length > maxSources && (!Array.isArray(sourceIds) || sourceIds.length === 0)) {
    orderedSources = orderedSources.slice(0, maxSources);
  }

  const profile = decryptProfileDoc(profileDoc, dek) || {};
  const masterResume = decryptResumeDoc(masterDoc, dek);
  const masterText = masterResume?.rawText || '';
  const results = [];
  const rateLimitMs = delayMs === 0 ? 0 : DEFAULT_HOST_RATE_LIMIT_MS;

  const BATCH_SIZE = 6;
  for (let start = 0; start < orderedSources.length; start += BATCH_SIZE) {
    const batch = orderedSources.slice(start, start + BATCH_SIZE);
    const settled = await Promise.allSettled(
      batch.map((source) =>
        runSingleSourceDiscovery({
          userId,
          userDek: dek,
          source,
          roleProfile,
          profile,
          masterText,
          dealbreakers: dealbreakers || {},
          fetchImpl,
          rateLimitMs,
          sleepImpl: delayMs === 0 ? async () => {} : undefined,
          persistExcluded: true,
          sourceTimeoutMs,
        })
      )
    );

    const batchResults = settled.map((outcome, i) => {
      if (outcome.status === 'fulfilled') return outcome.value;
      const src = batch[i];
      logger.error(
        { sourceId: String(src?._id || ''), platform: src?.platform, err: outcome.reason?.message },
        '[discovery] Source crashed unexpectedly in batch'
      );
      return {
        sourceId: String(src?._id || ''),
        name: src?.name || 'Unknown source',
        platform: src?.platform || 'unknown',
        status: 'error',
        errorCode: outcome.reason?.code || 'UNEXPECTED_ERROR',
        error: outcome.reason?.message || 'Source run failed unexpectedly',
        fetched: 0,
        matched: 0,
        storedNew: 0,
        updatedCount: 0,
        closedCount: 0,
      };
    });

    results.push(...batchResults);
    if (typeof onBatchComplete === 'function') {
      await onBatchComplete({
        processedSources: Math.min(orderedSources.length, start + batch.length),
        totalSources: orderedSources.length,
        batchResults,
        allResults: results,
      }).catch(() => {});
    }
  }

  logger.info(
    {
      userId: String(userId),
      sourcesProcessed: results.length,
      storedNew: results.reduce((sum, r) => sum + (r.storedNew || 0), 0),
      updatedCount: results.reduce((sum, r) => sum + (r.updatedCount || 0), 0),
      errors: results.filter((r) => r.status === 'error' || r.status === 'disabled').length,
    },
    '[discovery] Completed user discovery run'
  );

  return results;
}

/**
 * Start a tracked discovery run (`DiscoveryUserRun`) for a user, saving incrementally per batch.
 * Supports background execution (`background: true`, HTTP 202 + polling `GET /api/v1/discovery/runs/:id`)
 * so Render request timeouts never drop discovered jobs.
 */
export async function startUserDiscoveryRun({
  userId,
  sourceIds = null,
  includeStarterPresets = false,
  trigger = 'manual',
  background = true,
  maxSources = 60,
  fetchImpl = safeFetch,
  delayMs = 300,
  sourceTimeoutMs = 30000,
}) {
  const user = await User.findById(userId).select('_id').lean();
  if (!user) throw ApiError.notFound('User not found.');

  if (includeStarterPresets && (!Array.isArray(sourceIds) || sourceIds.length === 0)) {
    await syncMissingStarterSources(userId);
  }
  const existingTotal = await Source.countDocuments({ userId });
  if (existingTotal === 0 && (!Array.isArray(sourceIds) || sourceIds.length === 0)) {
    await syncMissingStarterSources(userId);
  }

  const enabledCount = await Source.countDocuments({
    userId,
    enabled: true,
    ...(Array.isArray(sourceIds) && sourceIds.length > 0 ? { _id: { $in: sourceIds } } : {}),
  });
  const targetTotal =
    maxSources > 0 && (!Array.isArray(sourceIds) || sourceIds.length === 0)
      ? Math.min(enabledCount, maxSources)
      : enabledCount;

  const runDoc = await DiscoveryUserRun.create({
    userId,
    trigger,
    status: 'running',
    totalSources: targetTotal,
    processedSources: 0,
    startedAt: new Date(),
  });

  const executeRun = async () => {
    try {
      const results = await runDiscoveryForUser({
        userId,
        sourceIds,
        includeStarterPresets: false,
        fetchImpl,
        delayMs,
        sourceTimeoutMs,
        maxSources,
        onBatchComplete: async ({ processedSources, totalSources, batchResults, allResults }) => {
          const fetchedCount = allResults.reduce((s, r) => s + (r.fetched || 0), 0);
          const matchedCount = allResults.reduce((s, r) => s + (r.matched || 0), 0);
          const storedNew = allResults.reduce((s, r) => s + (r.storedNew || 0), 0);
          const updatedCount = allResults.reduce((s, r) => s + (r.updatedCount || 0), 0);
          const failedCount = allResults.filter((r) => r.status === 'error' || r.status === 'disabled').length;
          const entries = batchResults.map((r) => ({
            sourceId: r.sourceId || '',
            name: r.name || '',
            platform: r.platform || '',
            status: r.status || 'success',
            fetched: r.fetched || 0,
            matched: r.matched || 0,
            storedNew: r.storedNew || 0,
            updatedCount: r.updatedCount || 0,
            error: r.error || '',
          }));
          await DiscoveryUserRun.updateOne(
            { _id: runDoc._id },
            {
              $set: {
                totalSources,
                processedSources,
                fetchedCount,
                matchedCount,
                storedNew,
                updatedCount,
                failedCount,
              },
              $push: { sourceResults: { $each: entries } },
            }
          ).catch(() => {});
        },
      });

      const failedCount = results.filter((r) => r.status === 'error' || r.status === 'disabled').length;
      const okCount = results.filter((r) => r.status === 'success').length;
      const finalStatus =
        results.length > 0 && okCount === 0 && failedCount > 0
          ? 'failed'
          : failedCount > 0
            ? 'partial'
            : 'completed';

      await DiscoveryUserRun.updateOne(
        { _id: runDoc._id },
        {
          $set: {
            status: finalStatus,
            processedSources: results.length,
            finishedAt: new Date(),
          },
        }
      ).catch(() => {});
      return results;
    } catch (err) {
      logger.error({ runId: String(runDoc._id), err: err.message }, '[discovery] Background run failed');
      await DiscoveryUserRun.updateOne(
        { _id: runDoc._id },
        {
          $set: {
            status: 'failed',
            errorMessage: err.message || 'Discovery run failed',
            finishedAt: new Date(),
          },
        }
      ).catch(() => {});
      if (!background) throw err;
      return [];
    }
  };

  if (background) {
    setImmediate(() => {
      executeRun().catch(() => {});
    });
    return { run: runDoc.toObject(), background: true };
  }

  const results = await executeRun();
  const updatedRun = await DiscoveryUserRun.findById(runDoc._id).lean();
  return { run: updatedRun || runDoc.toObject(), results, background: false };
}

/**
 * Recalculate matchScore, explainable scoreBreakdown, whyMatched, whatsMissing, verdict, and taxonomy
 * on all 'new' inbox jobs for a user.
 */
export async function rescoreInboxForUser({ userId, userDek }) {
  const canQueryUserJobs =
    mongoose.connection?.readyState === 1 || UserJob.find !== mongoose.Model.find;

  const [profileDoc, masterDoc, dealbreakers, inboxDocs, roleProfile, userJobDocs] = await Promise.all([
    Profile.findOne({ userId }).lean(),
    Resume.findOne({ userId, isMaster: true }).lean(),
    DealbreakerConfig.findOne({ userId }).lean(),
    DiscoveredJob.find({ userId, status: 'new' }).lean(),
    getOrGenerateRoleProfile({ userId, userDek, useAiSynonyms: false }),
    canQueryUserJobs ? UserJob.find({ userId, status: 'new', jobId: { $ne: null } }).lean() : [],
  ]);

  const profile = decryptProfileDoc(profileDoc, userDek) || {};
  const masterResume = decryptResumeDoc(masterDoc, userDek);
  const masterText = masterResume?.rawText || '';

  let updatedUserJobCount = 0;
  if (Array.isArray(userJobDocs) && userJobDocs.length > 0) {
    const pubIds = userJobDocs.map((u) => u.jobId);
    const pubDocs = await PublicJob.find({ _id: { $in: pubIds } }).lean();
    const pubMap = new Map(pubDocs.map((p) => [String(p._id), p]));
    const ujOps = [];

    for (const uj of userJobDocs) {
      const pub = pubMap.get(String(uj.jobId));
      if (!pub) continue;
      const locText = (pub.locations || [])
        .map((l) => [l.city, l.state, l.country].filter(Boolean).join(', '))
        .filter(Boolean)
        .join(', ');
      const scored = scoreJobAgainstRoleProfile({
        job: {
          title: pub.title,
          normalizedTitle: pub.normalizedTitle,
          company: pub.company,
          location: locText,
          locations: pub.locations,
          remoteType: pub.remoteType,
          salaryMin: pub.salary?.min ?? null,
          salaryMax: pub.salary?.max ?? null,
          currency: pub.salary?.currency ?? null,
          salaryPeriod: pub.salary?.period ?? null,
          skills: pub.skills || [],
          descriptionText: pub.descriptionText || '',
          postedAt: pub.postedAt,
        },
        roleProfile,
        masterResumeText: masterText,
      });
      const verdictRes = evaluateShouldIApply({
        job: {
          company: pub.company,
          title: pub.title,
          location: locText,
          salaryRangeText: pub.salary?.rawText || '',
          jdText: pub.descriptionText || '',
          postedDate: pub.postedAt,
          matchScore: scored.matchScore,
        },
        profile,
        masterResumeText: masterText,
        dealbreakers: dealbreakers || {},
        qualityFlags: scored.qualityFlags || [],
      });
      const locClass = classifyJobLocationTier({
        job: pub,
        eligibility: pub.eligibility,
        roleProfile,
      });
      const vLower = String(verdictRes.verdict || 'maybe').toLowerCase();
      ujOps.push({
        updateOne: {
          filter: { _id: uj._id, userId },
          update: {
            $set: {
              matchScore: scored.matchScore,
              verdict: ['yes', 'maybe', 'no'].includes(vLower) ? vLower : 'maybe',
              scoreBreakdown: scored.scoreBreakdown,
              whyMatched: scored.whyMatched,
              whatsMissing: scored.whatsMissing,
              locationTier: locClass.locationTier,
              preferredCityRank: locClass.preferredCityRank,
              eligibilityStatus: locClass.eligibilityStatus,
              eligibilityReason: locClass.eligibilityReason,
              timezoneRequirement: locClass.timezoneRequirement,
            },
          },
        },
      });
    }
    if (ujOps.length > 0) {
      await UserJob.bulkWrite(ujOps, { ordered: false });
      updatedUserJobCount = ujOps.length;
    }
  }

  if (!inboxDocs || inboxDocs.length === 0) {
    return { updatedCount: updatedUserJobCount, totalChecked: updatedUserJobCount };
  }

  const ops = [];
  for (const doc of inboxDocs) {
    const dec = decryptDiscoveredJobDoc(doc, userDek);
    const scored = scoreJobAgainstRoleProfile({
      job: {
        ...dec,
        title: doc.title,
        descriptionText: dec.description,
        locations: dec.locations,
        postedAt: doc.postedDate,
      },
      roleProfile,
      masterResumeText: masterText,
    });

    const verdictRes = evaluateShouldIApply({
      job: {
        company: doc.company,
        title: doc.title,
        location: dec.location,
        salaryRangeText: doc.salaryRangeText,
        jdText: dec.description,
        postedDate: doc.postedDate,
        matchScore: scored.matchScore,
      },
      profile,
      masterResumeText: masterText,
      dealbreakers: dealbreakers || {},
      qualityFlags: scored.qualityFlags || [],
    });

    ops.push({
      updateOne: {
        filter: { _id: doc._id, userId },
        update: {
          $set: {
            matchScore: scored.matchScore,
            scoringVersion: 2,
            scoreBreakdown: scored.scoreBreakdown,
            whyMatched: scored.whyMatched,
            whatsMissing: scored.whatsMissing,
            qualityFlags: scored.qualityFlags,
            verdict: verdictRes.verdict,
            verdictReasons: verdictRes.topReasons,
            workMode: dec.workMode,
            jobType: dec.jobType,
            region: dec.region,
          },
        },
      },
    });
  }

  if (ops.length > 0) {
    await DiscoveredJob.bulkWrite(ops, { ordered: false });
  }

  return {
    updatedCount: ops.length + updatedUserJobCount,
    totalChecked: inboxDocs.length + (userJobDocs?.length || 0),
  };
}

/**
 * Perform an immediate live search across selected public job boards without requiring saved Sources.
 * Evaluates robots.txt, SSRF rules, keywords, location, Master Resume match, verdict, and quality flags.
 */
export async function quickSearchPublicJobs({
  userId,
  userDek,
  keywords = [],
  locations = [],
  platforms = [
    'arbeitnow',
    'himalayas',
    'jobicy',
    'themuse',
    'workingnomads',
    'remotive',
    'remoteok',
    'weworkremotely',
    'hn_hiring',
    'adzuna',
    'jooble',
  ],
  companySlug = '',
  atsPlatform = '',
  workMode = 'all',
  jobType = 'all',
  region = 'all',
  includeGlobalStarterBoards = false,
  includeExcluded = false,
  matchProfile = true,
  minMatchScore = 0,
  fetchImpl = safeFetch,
}) {
  const isDbConnected = mongoose.connection?.readyState === 1;
  const [profileDoc, masterDoc, dealbreakers, roleProfile] = await Promise.all([
    Profile.findOne({ userId }).lean(),
    Resume.findOne({ userId, isMaster: true }).lean(),
    DealbreakerConfig.findOne({ userId }).lean(),
    isDbConnected && userId
      ? getOrGenerateRoleProfile({ userId, userDek, useAiSynonyms: false }).catch(() => ({}))
      : Promise.resolve({}),
  ]);

  const profile = decryptProfileDoc(profileDoc, userDek) || {};
  const masterResume = decryptResumeDoc(masterDoc, userDek);
  const masterText = masterResume?.rawText || '';
  const masterStructured = masterResume?.structured || null;
  const candidateSignals = buildCandidateSearchSignals({
    masterResumeText: masterText,
    masterResumeStructured: masterStructured,
    profile,
  });

  const targetKeys = new Set();
  const targets = [];
  const pushTarget = (t) => {
    const k = `${t.platform}:${t.companyIdentifier || ''}`;
    if (!targetKeys.has(k)) {
      targetKeys.add(k);
      targets.push(t);
    }
  };

  for (const platform of platforms) {
    pushTarget({ platform, companyIdentifier: '', keywords });
  }
  if (
    includeGlobalStarterBoards ||
    jobType === 'internship' ||
    region === 'india' ||
    region === 'other_countries'
  ) {
    if (jobType === 'internship' || includeGlobalStarterBoards) {
      pushTarget({ platform: 'themuse', companyIdentifier: 'internships', keywords });
    }
    if (region === 'india' || includeGlobalStarterBoards) {
      pushTarget({ platform: 'themuse', companyIdentifier: 'india', keywords });
      for (const co of PRIORITY_STARTER_COMPANIES.filter((c) => c.regionTag === 'india')) {
        pushTarget({ platform: co.platform, companyIdentifier: co.companyIdentifier, keywords });
      }
    }
    if (includeGlobalStarterBoards || region === 'other_countries') {
      for (const co of PRIORITY_STARTER_COMPANIES.filter((c) => c.regionTag !== 'india')) {
        pushTarget({ platform: co.platform, companyIdentifier: co.companyIdentifier, keywords });
      }
    }
  }
  if (
    companySlug &&
    [
      'greenhouse',
      'lever',
      'ashby',
      'workable',
      'smartrecruiters',
      'recruitee',
      'teamtailor',
      'personio',
    ].includes(atsPlatform)
  ) {
    const customTarget = {
      platform: atsPlatform,
      companyIdentifier: companySlug,
      keywords,
    };
    targets.unshift(customTarget);
  }

  const ADAPTER_ONLY_PLATFORMS = new Set([
    'smartrecruiters',
    'recruitee',
    'teamtailor',
    'personio',
    'adzuna',
    'jooble',
  ]);

  const withQuickTimeout = (promise, ms = 10000) => {
    let timer;
    return Promise.race([
      promise,
      new Promise((_, reject) => {
        timer = setTimeout(() => reject(new Error('Source request timed out')), ms);
      }),
    ]).finally(() => clearTimeout(timer));
  };

  const allRaw = [];
  const sourceStatuses = [];

  await Promise.allSettled(
    targets.map(async (target) => {
      const label = target.companyIdentifier
        ? `${target.platform}:${target.companyIdentifier}`
        : target.platform;
      try {
        let fetched = [];
        let attribution = '';
        if (ADAPTER_ONLY_PLATFORMS.has(target.platform)) {
          const adapterRes = await withQuickTimeout(
            discoverFromAdapter(target, { fetchImpl, rateLimitMs: 0, useCache: false })
          );
          if (adapterRes.skippedReason) {
            sourceStatuses.push({
              platform: label,
              status: 'skipped',
              fetchedCount: 0,
              reason: adapterRes.skippedReason,
            });
            return;
          }
          attribution = adapterRes.attribution || '';
          fetched = (adapterRes.jobs || []).map((j) => ({
            platform: target.platform,
            company: j.company,
            title: j.title,
            link: j.applyUrl || j.canonicalUrl,
            location: j.location || (j.locations || [])[0]?.city || '',
            description: j.descriptionText || '',
            postedDate: j.postedAt || null,
            salaryRangeText: j.salaryRangeText || '',
            employmentType: j.employmentType || '',
            workplaceType: j.remoteType || '',
          }));
        } else {
          fetched = await withQuickTimeout(fetchJobsForSource(target, { fetchImpl }));
        }
        allRaw.push(...fetched);
        sourceStatuses.push({
          platform: label,
          status: 'ok',
          fetchedCount: fetched.length,
          ...(attribution ? { attribution } : {}),
        });
      } catch (err) {
        sourceStatuses.push({
          platform: label,
          status: 'error',
          fetchedCount: 0,
          error: err.message || 'Fetch failed',
        });
      }
    })
  );

  const effectiveMinScore =
    minMatchScore > 0
      ? minMatchScore
      : matchProfile && keywords.length === 0 && candidateSignals.hasCandidateContext
        ? 20
        : 0;

  let jobs = filterDedupeAndScoreJobs({
    rawJobs: allRaw,
    keywords,
    locations,
    masterResumeText: masterText,
    masterResumeStructured: masterStructured,
    profile,
    dealbreakers: dealbreakers || {},
    onlyRelevant: Boolean(matchProfile && candidateSignals.hasCandidateContext),
    minMatchScore: effectiveMinScore,
  });

  if (workMode && workMode !== 'all') {
    jobs = jobs.filter((j) => j.workMode === workMode);
  }
  if (jobType && jobType !== 'all') {
    jobs = jobs.filter((j) => j.jobType === jobType);
  }
  if (region && region !== 'all') {
    jobs = jobs.filter((j) => j.region === region);
  }

  // Classify every matched job with structured India-first eligibility & Location Priority Tier & Scam flags
  const classifiedJobs = jobs.map((job) => {
    const locClass = classifyJobLocationTier({ job, roleProfile });
    const scam = detectScamSignals({
      title: job.title,
      company: job.company,
      applyUrl: job.canonicalUrl || job.link,
      salaryRangeText: job.salaryRangeText,
      descriptionText: job.description || job.jdText || '',
    });
    return {
      ...job,
      locationTier: locClass.locationTier,
      tierLabel: locClass.tierLabel,
      preferredCityRank: locClass.preferredCityRank,
      eligibilityStatus: locClass.eligibilityStatus,
      eligibilityReason: locClass.eligibilityReason,
      timezoneRequirement: locClass.timezoneRequirement,
      eligibility: locClass.eligibility,
      scam,
      scamFlagged: scam.isFlagged,
    };
  });

  // Sort strictly by Location Priority Tier -> Preferred City Rank -> Keyword Hits -> Match Score -> Freshness
  classifiedJobs.sort((a, b) => {
    const tierDiff = (a.locationTier || 2) - (b.locationTier || 2);
    if (tierDiff !== 0) return tierDiff;
    const cityDiff = (a.preferredCityRank ?? 500) - (b.preferredCityRank ?? 500);
    if (cityDiff !== 0) return cityDiff;
    if (keywords.length > 0) {
      const titleHitDiff = (b.titleKeywordHits || 0) - (a.titleKeywordHits || 0);
      if (titleHitDiff !== 0) return titleHitDiff;
      const kwDiff = (b.keywordHits || 0) - (a.keywordHits || 0);
      if (kwDiff !== 0) return kwDiff;
    }
    const scoreDiff = (b.matchScore || 0) - (a.matchScore || 0);
    if (scoreDiff !== 0) return scoreDiff;
    const aTime = a.postedDate ? new Date(a.postedDate).getTime() : 0;
    const bTime = b.postedDate ? new Date(b.postedDate).getTime() : 0;
    return bTime - aTime;
  });

  // Persist ALL discovered/matched jobs into MongoDB (`jobs` + `user_jobs`) BEFORE returning them to the client
  let storedNew = 0;
  let updatedCount = 0;
  let failedCount = 0;
  const persistedByCanon = new Map();

  if (isDbConnected && userId && classifiedJobs.length > 0) {
    try {
      const toPersist = classifiedJobs.slice(0, 120).map((j) => ({
        title: j.title,
        company: j.company,
        location: j.location,
        description: j.description || j.jdText || '',
        link: j.canonicalUrl || j.link,
        postedDate: j.postedDate,
        salaryRangeText: j.salaryRangeText,
        employmentType: j.employmentType || j.jobType,
        remoteType: j.workMode === 'remote' || j.workMode === 'hybrid' || j.workMode === 'onsite' ? j.workMode : undefined,
        source: j.platform || 'quick_search',
        eligibility: j.eligibility,
        scam: j.scam,
        govtDetails: j.govtDetails,
      }));
      const batchResult = await saveJobsBatch(toPersist, {
        sourceName: 'quick_search',
        now: new Date(),
      });
      storedNew = batchResult.created || 0;
      updatedCount = batchResult.updated || 0;
      failedCount = batchResult.failed || 0;

      const byCanon = new Map();
      const byNormTitle = new Map();
      for (const pub of batchResult.jobs || []) {
        if (pub.canonicalUrl) byCanon.set(pub.canonicalUrl, pub);
        byNormTitle.set(`${String(pub.company || '').toLowerCase()}|${pub.title?.toLowerCase() || ''}`, pub);
      }

      for (const j of classifiedJobs.slice(0, 120)) {
        const pub =
          byCanon.get(j.canonicalUrl) ||
          byNormTitle.get(`${String(j.company || '').toLowerCase()}|${String(j.title || '').toLowerCase()}`);
        if (!pub?._id) continue;
        const uj = await upsertUserJobForSharedJob({
          userId,
          jobId: pub._id,
          matchScore: j.matchScore || 0,
          verdict: String(j.verdict || 'maybe').toLowerCase(),
          scoreBreakdown: {},
          whyMatched: (j.matchedSkills || []).length > 0 ? `Skills matched: ${j.matchedSkills.join(', ')}` : '',
          whatsMissing: '',
          locationTier: j.locationTier,
          preferredCityRank: j.preferredCityRank,
          eligibilityStatus: j.eligibilityStatus,
          eligibilityReason: j.eligibilityReason,
          timezoneRequirement: j.timezoneRequirement,
          scamFlagged: Boolean(pub.scam?.isFlagged || j.scamFlagged),
          fresherFriendly: Boolean(pub.indiaMeta?.fresherFriendly),
          isGovernment: Boolean(pub.govtDetails?.isGovernment),
          hasSalary: Boolean(pub.salary?.min != null || pub.salary?.max != null),
          source: j.platform || 'quick_search',
        });
        if (uj?._id) {
          persistedByCanon.set(j.canonicalUrl, String(uj._id));
        }
      }
    } catch (err) {
      logger.error({ userId: String(userId), err: err.message }, '[quickSearch] Persistence error');
      failedCount += 1;
    }
  }

  const visibleJobs = (includeExcluded
    ? classifiedJobs
    : classifiedJobs.filter((j) => j.locationTier !== 4)
  ).filter((j) => !j.scamFlagged);

  const groupedByPlatform = new Map();
  for (const job of visibleJobs) {
    const key = job.platform || 'other';
    if (!groupedByPlatform.has(key)) groupedByPlatform.set(key, []);
    groupedByPlatform.get(key).push(
      persistedByCanon.has(job.canonicalUrl)
        ? { ...job, _id: persistedByCanon.get(job.canonicalUrl), isNewUnseen: true }
        : job
    );
  }

  const diversified = [];
  for (const bucket of groupedByPlatform.values()) {
    diversified.push(...bucket.slice(0, 15));
  }

  diversified.sort((a, b) => {
    const tierDiff = (a.locationTier || 2) - (b.locationTier || 2);
    if (tierDiff !== 0) return tierDiff;
    const cityDiff = (a.preferredCityRank ?? 500) - (b.preferredCityRank ?? 500);
    if (cityDiff !== 0) return cityDiff;
    if (keywords.length > 0) {
      const titleHitDiff = (b.titleKeywordHits || 0) - (a.titleKeywordHits || 0);
      if (titleHitDiff !== 0) return titleHitDiff;
      const kwDiff = (b.keywordHits || 0) - (a.keywordHits || 0);
      if (kwDiff !== 0) return kwDiff;
    }
    const scoreDiff = (b.matchScore || 0) - (a.matchScore || 0);
    if (scoreDiff !== 0) return scoreDiff;
    const aTime = a.postedDate ? new Date(a.postedDate).getTime() : 0;
    const bTime = b.postedDate ? new Date(b.postedDate).getTime() : 0;
    return bTime - aTime;
  });

  return {
    jobs: diversified.slice(0, 60),
    sourceStatuses,
    persisted: Boolean(isDbConnected && userId),
    storedNew,
    updatedCount,
    failedCount,
    hasProfileOrResume: candidateSignals.hasCandidateContext,
    profileApplied: Boolean(matchProfile && candidateSignals.hasCandidateContext),
  };
}

/**
 * Interleave discovered jobs across platforms within 10-point matchScore tiers
 * so one high-volume feed (e.g. HN Hiring) never hides other websites when scores tie.
 */
export function balanceJobsAcrossPlatforms(platformBuckets = [], limit = 200) {
  const tierMap = new Map();

  for (const bucket of platformBuckets) {
    if (!Array.isArray(bucket)) continue;
    for (const job of bucket) {
      if (!job) continue;
      const tier = Math.floor(Math.max(0, Math.min(100, Number(job.matchScore || 0))) / 10);
      if (!tierMap.has(tier)) tierMap.set(tier, new Map());
      const byPlatform = tierMap.get(tier);
      const pf = job.platform || 'other';
      if (!byPlatform.has(pf)) byPlatform.set(pf, []);
      byPlatform.get(pf).push(job);
    }
  }

  const sortedTiers = Array.from(tierMap.keys()).sort((a, b) => b - a);
  const merged = [];

  for (const tier of sortedTiers) {
    const queues = Array.from(tierMap.get(tier).values());
    let index = 0;
    while (merged.length < limit) {
      let addedInPass = false;
      for (const q of queues) {
        if (index < q.length) {
          merged.push(q[index]);
          addedInPass = true;
          if (merged.length >= limit) break;
        }
      }
      if (!addedInPass) break;
      index += 1;
    }
    if (merged.length >= limit) break;
  }

  return merged;
}

/**
 * Heuristic check indicating whether a posting is suitable for freshers / entry-level candidates (0–2 yrs).
 */
export function isFresherFriendlyJob(job = {}) {
  const title = String(job.title || '');
  const text = `${title} ${job.description || ''}`.toLowerCase();
  const hasSeniorTitle = /\b(senior|sr\.?|staff|principal|lead|architect|director|vp|manager|head\s+of)\b/i.test(
    title
  );
  if (hasSeniorTitle) return false;

  const explicitFresher =
    /\b(fresher|entry[\s-]?level|new\s+grad|graduate|junior|jr\.?|intern(?:ship)?|trainee|associate|sde[\s-]?1|sde[\s-]?i|0\s*[-–to]+\s*[12]\s*(?:years?|yrs?))\b/i.test(
      text
    );
  if (explicitFresher) return true;

  const highYears = text.match(/(?:minimum|at\s+least|min\.?)?\s*([3-9]|1\d)\s*\+?\s*(?:years?|yrs?)\s+(?:of\s+)?(?:experience|exp)?/i);
  return !highYears;
}

/**
 * Generate safe search URLs for platforms whose ToS forbid automated scraping.
 * Links open in a new tab for manual browsing; JobPilot never scrapes these sites.
 */
export function buildJobBoardSearchLinks({ role = '', city = '', fresher = false }) {
  const cleanRole = String(role || '').trim() || 'Software Engineer';
  const cleanCity = String(city || '').trim();
  const qRole = encodeURIComponent(cleanRole);
  const qCity = encodeURIComponent(cleanCity);
  const naukriCitySlug = cleanCity
    ? encodeURIComponent(cleanCity.toLowerCase().replace(/\s+/g, '-'))
    : 'india';
  const qCombined = encodeURIComponent(
    [cleanRole, fresher ? 'fresher junior entry level' : '', cleanCity].filter(Boolean).join(' ')
  );
  const indeedRole = fresher ? `${cleanRole} (fresher OR "entry level" OR junior)` : cleanRole;
  const xQuery = fresher
    ? `${cleanRole} ${cleanCity} (fresher OR "entry level" OR internship) hiring`.trim()
    : `${cleanRole} ${cleanCity} hiring`.trim();

  return [
    {
      platform: 'LinkedIn',
      note: fresher
        ? 'Opens last 24h Internship & Entry-Level search in new tab'
        : 'Opens last 24h search in new tab (no scraping)',
      url: `https://www.linkedin.com/jobs/search/?keywords=${qRole}&location=${qCity}&f_TPR=r86400${
        fresher ? '&f_E=1%2C2' : ''
      }`,
    },
    {
      platform: 'Naukri',
      note: fresher
        ? 'Opens 0-year / fresher search in new tab'
        : 'Opens recent role/city search in new tab',
      url: `https://www.naukri.com/jobs-in-${naukriCitySlug}?k=${qRole}&jobAge=1${
        fresher ? '&experience=0' : ''
      }`,
    },
    {
      platform: 'Indeed India',
      note: fresher
        ? 'Opens last 24h fresher / entry-level search in new tab'
        : 'Opens last 24h India search in new tab',
      url: `https://in.indeed.com/jobs?q=${encodeURIComponent(indeedRole)}&l=${qCity || 'India'}&fromage=1`,
    },
    {
      platform: 'Glassdoor India',
      note: 'Opens Glassdoor India jobs search in new tab (no scraping)',
      url: `https://www.glassdoor.co.in/Job/jobs.htm?sc.keyword=${qRole}`,
    },
    {
      platform: 'Instahyre',
      note: 'Opens Instahyre skill/location search in new tab (login protected)',
      url: `https://www.instahyre.com/search-jobs/?search=true&skills=${qRole}&location=${qCity || 'India'}`,
    },
    {
      platform: 'Internshala',
      note: 'Opens Internshala fresher/internship search in new tab',
      url: `https://internshala.com/internships/keywords-${encodeURIComponent(cleanRole.toLowerCase())}/`,
    },
    {
      platform: 'Unstop',
      note: 'Opens Unstop jobs & campus challenges search in new tab',
      url: `https://unstop.com/jobs?search=${qRole}`,
    },
    {
      platform: 'Wellfound',
      note: 'Opens Wellfound startup jobs search in new tab',
      url: `https://wellfound.com/jobs?query=${qCombined}`,
    },
    {
      platform: 'X / Twitter',
      note: 'Opens hiring posts search in new tab',
      url: `https://x.com/search?q=${encodeURIComponent(xQuery)}&f=live`,
    },
    {
      platform: 'Employment News (Official Govt)',
      note: 'Official Government of India employment publication (verify on official portal)',
      url: 'https://employmentnews.gov.in/',
    },
  ];
}
