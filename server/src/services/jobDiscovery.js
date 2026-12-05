import { Source } from '../models/Source.js';
import { DiscoveredJob } from '../models/DiscoveredJob.js';
import { Profile } from '../models/Profile.js';
import { Resume } from '../models/Resume.js';
import { DealbreakerConfig } from '../models/DealbreakerConfig.js';
import { User } from '../models/User.js';
import { ApiError } from '../utils/apiError.js';
import { decryptDataKey } from '../utils/encryption.js';
import { safeFetch } from '../utils/ssrf.js';
import {
  canonicalizeJobUrl,
  computeCanonicalUrlHash,
  computeJdFingerprint,
} from './duplicateDetector.js';
import { compareResumeToJd } from './resumeTailor.js';
import { evaluateShouldIApply } from './applyVerdict.js';
import { analyzeJobQualityFlags } from './jobQualityFlags.js';
import {
  decryptProfileDoc,
  decryptResumeDoc,
  encryptDiscoveredJobFields,
} from './fieldCrypto.js';

export const ALLOWED_DISCOVERY_HOSTS = [
  'boards-api.greenhouse.io',
  'api.lever.co',
  'api.ashbyhq.com',
  'apply.workable.com',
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
];

export const DEFAULT_STARTER_SOURCES = [
  { name: 'Arbeitnow Public Job Board', platform: 'arbeitnow', companyIdentifier: '', schedule: 'daily' },
  { name: 'Himalayas Remote Jobs', platform: 'himalayas', companyIdentifier: '', schedule: 'daily' },
  { name: 'Jobicy Remote Jobs Feed', platform: 'jobicy', companyIdentifier: '', schedule: 'daily' },
  { name: 'The Muse Engineering Jobs', platform: 'themuse', companyIdentifier: '', schedule: 'daily' },
  { name: 'Working Nomads Remote Feed', platform: 'workingnomads', companyIdentifier: '', schedule: 'daily' },
  { name: 'Remotive Remote Tech Feed', platform: 'remotive', companyIdentifier: '', schedule: 'daily' },
  { name: 'WeWorkRemotely RSS', platform: 'weworkremotely', companyIdentifier: '', schedule: 'daily' },
  { name: 'HN Who Is Hiring', platform: 'hn_hiring', companyIdentifier: '', schedule: 'daily' },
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
    await Source.insertMany(toCreate);
  }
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
  return list.map((j) => ({
    platform: 'lever',
    company: companySlug,
    title: j.text || 'Untitled Role',
    link: j.hostedUrl || j.applyUrl || '',
    location: j.categories?.location || '',
    description: stripHtmlTags(j.descriptionPlain || j.description || ''),
    postedDate: j.createdAt ? new Date(j.createdAt) : null,
    salaryRangeText: j.salaryRange
      ? `${j.salaryRange.min || ''}-${j.salaryRange.max || ''} ${j.salaryRange.currency || ''}`.trim()
      : '',
  }));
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
      const res = await fetchDiscoveryUrl(
        'https://www.themuse.com/api/public/jobs?category=Software%20Engineering&page=1',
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

/**
 * Filter raw discovered jobs by keywords & locations, dedupe by canonical URL,
 * score against Master Resume, evaluate verdict, and attach quality flags.
 */
export function filterDedupeAndScoreJobs({
  rawJobs = [],
  keywords = [],
  locations = [],
  masterResumeText = '',
  profile = {},
  dealbreakers = {},
  now = new Date(),
}) {
  const kwLower = keywords.map((k) => k.trim().toLowerCase()).filter(Boolean);
  const locLower = locations.map((l) => l.trim().toLowerCase()).filter(Boolean);
  const seenUrls = new Set();
  const fpCounts = new Map();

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

    const searchBlob = `${job.title} ${job.company} ${job.description}`.toLowerCase();
    if (kwLower.length > 0 && !kwLower.some((kw) => searchBlob.includes(kw))) {
      continue;
    }

    const jobLoc = `${job.location} ${job.title}`.toLowerCase();
    if (locLower.length > 0 && !locLower.some((loc) => jobLoc.includes(loc))) {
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

    const match = compareResumeToJd({
      resumeText: masterResumeText,
      profileSkills: profile.skills || [],
      jdText: `${job.title}\n${job.description}`,
    });

    const verdictRes = evaluateShouldIApply({
      job: {
        company: job.company,
        title: job.title,
        location: job.location,
        salaryRangeText: job.salaryRangeText,
        jdText: job.description,
        postedDate: job.postedDate,
        matchScore: match.matchScore,
      },
      profile,
      masterResumeText,
      dealbreakers,
      qualityFlags,
      now,
    });

    processed.push({
      ...job,
      canonicalUrl,
      canonicalUrlHash: urlHash,
      jdFingerprint,
      repostCount,
      matchScore: match.matchScore,
      verdict: verdictRes.verdict,
      verdictReasons: verdictRes.topReasons,
      qualityFlags,
    });
  }

  processed.sort((a, b) => {
    const scoreDiff = b.matchScore - a.matchScore;
    if (scoreDiff !== 0) return scoreDiff;
    const aTime = a.postedDate ? new Date(a.postedDate).getTime() : 0;
    const bTime = b.postedDate ? new Date(b.postedDate).getTime() : 0;
    return bTime - aTime;
  });
  return processed;
}

/**
 * Run discovery for all enabled sources of a specific user and store encrypted DiscoveredJob docs.
 */
export async function runDiscoveryForUser({
  userId,
  sourceIds = null,
  includeStarterPresets = false,
  fetchImpl = safeFetch,
  delayMs = 300,
}) {
  const user = await User.findById(userId).select('+dataKeyCiphertext').lean();
  if (!user) throw ApiError.notFound('User not found.');
  const dek = decryptDataKey(user.dataKeyCiphertext);

  if (includeStarterPresets && (!Array.isArray(sourceIds) || sourceIds.length === 0)) {
    await syncMissingStarterSources(userId);
  }

  let [sourceDocs, profileDoc, masterDoc, dealbreakers] = await Promise.all([
    Source.find({
      userId,
      enabled: true,
      ...(Array.isArray(sourceIds) && sourceIds.length > 0 ? { _id: { $in: sourceIds } } : {}),
    }),
    Profile.findOne({ userId }).lean(),
    Resume.findOne({ userId, isMaster: true }).lean(),
    DealbreakerConfig.findOne({ userId }).lean(),
  ]);

  // Auto-provision default open public feeds on first "Run Discovery Now" click if user has zero sources
  if (sourceDocs.length === 0 && (!Array.isArray(sourceIds) || sourceIds.length === 0)) {
    const existingTotal = await Source.countDocuments({ userId });
    if (existingTotal === 0) {
      await syncMissingStarterSources(userId);
      sourceDocs = await Source.find({ userId, enabled: true });
    }
  }

  const profile = decryptProfileDoc(profileDoc, dek) || {};
  const masterResume = decryptResumeDoc(masterDoc, dek);
  const masterText = masterResume?.rawText || '';

  const results = [];

  for (let i = 0; i < sourceDocs.length; i += 1) {
    const source = sourceDocs[i];
    if (i > 0 && delayMs > 0) {
      await sleep(delayMs);
    }

    try {
      const rawJobs = await fetchJobsForSource(source, { fetchImpl });
      const filtered = filterDedupeAndScoreJobs({
        rawJobs,
        keywords: source.keywords || [],
        locations: source.locations || [],
        masterResumeText: masterText,
        profile,
        dealbreakers: dealbreakers || {},
      });

      const toStore = filtered.slice(0, MAX_JOBS_PER_SOURCE_RUN);
      let storedCount = 0;
      for (const item of toStore) {
        const encrypted = encryptDiscoveredJobFields(
          {
            link: item.link,
            location: item.location,
            description: item.description,
          },
          dek
        );

        const upsertRes = await DiscoveredJob.updateOne(
          { userId, canonicalUrlHash: item.canonicalUrlHash },
          {
            $setOnInsert: {
              userId,
              sourceId: source._id,
              platform: item.platform,
              company: item.company,
              title: item.title,
              canonicalUrlHash: item.canonicalUrlHash,
              jdFingerprint: item.jdFingerprint,
              salaryRangeText: item.salaryRangeText,
              postedDate: item.postedDate,
              matchScore: item.matchScore,
              verdict: item.verdict,
              verdictReasons: item.verdictReasons,
              qualityFlags: item.qualityFlags,
              repostCount: item.repostCount,
              status: 'new',
              discoveredAt: new Date(),
              ...encrypted,
            },
          },
          { upsert: true }
        );

        if (upsertRes.upsertedCount > 0) {
          storedCount += 1;
        }
      }

      source.lastRunAt = new Date();
      source.lastRunStatus = 'success';
      source.lastRunMessage = `Fetched ${rawJobs.length}, matched ${filtered.length}, added ${storedCount} new`;
      source.lastFetchedCount = rawJobs.length;
      source.lastStoredCount = storedCount;
      await source.save();

      results.push({
        sourceId: String(source._id),
        name: source.name,
        platform: source.platform,
        status: 'success',
        fetched: rawJobs.length,
        matched: filtered.length,
        storedNew: storedCount,
      });
    } catch (err) {
      source.lastRunAt = new Date();
      source.lastRunStatus = 'error';
      source.lastRunMessage = err.message || 'Discovery failed';
      await source.save();

      results.push({
        sourceId: String(source._id),
        name: source.name,
        platform: source.platform,
        status: 'error',
        error: err.message,
      });
    }
  }

  return results;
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
  ],
  companySlug = '',
  atsPlatform = '',
  fetchImpl = safeFetch,
}) {
  const [profileDoc, masterDoc, dealbreakers] = await Promise.all([
    Profile.findOne({ userId }).lean(),
    Resume.findOne({ userId, isMaster: true }).lean(),
    DealbreakerConfig.findOne({ userId }).lean(),
  ]);

  const profile = decryptProfileDoc(profileDoc, userDek) || {};
  const masterResume = decryptResumeDoc(masterDoc, userDek);
  const masterText = masterResume?.rawText || '';

  const targets = platforms.map((platform) => ({ platform, companyIdentifier: '', keywords }));
  if (companySlug && ['greenhouse', 'lever', 'ashby', 'workable'].includes(atsPlatform)) {
    targets.unshift({
      platform: atsPlatform,
      companyIdentifier: companySlug,
      keywords,
    });
  }

  const allRaw = [];
  const sourceStatuses = [];

  for (const target of targets) {
    try {
      const fetched = await fetchJobsForSource(target, { fetchImpl });
      allRaw.push(...fetched);
      sourceStatuses.push({
        platform: target.platform,
        status: 'ok',
        fetchedCount: fetched.length,
      });
    } catch (err) {
      sourceStatuses.push({
        platform: target.platform,
        status: 'error',
        fetchedCount: 0,
        error: err.message || 'Fetch failed',
      });
    }
  }

  const jobs = filterDedupeAndScoreJobs({
    rawJobs: allRaw,
    keywords,
    locations,
    masterResumeText: masterText,
    profile,
    dealbreakers: dealbreakers || {},
  });

  const groupedByPlatform = new Map();
  for (const job of jobs) {
    const key = job.platform || 'other';
    if (!groupedByPlatform.has(key)) groupedByPlatform.set(key, []);
    groupedByPlatform.get(key).push(job);
  }

  return {
    jobs: balanceJobsAcrossPlatforms(Array.from(groupedByPlatform.values()), 60),
    sourceStatuses,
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
 * Generate safe search URLs for platforms whose ToS forbid automated scraping.
 * Links open in a new tab for manual browsing; JobPilot never scrapes these sites.
 */
export function buildJobBoardSearchLinks({ role = '', city = '' }) {
  const cleanRole = String(role || '').trim() || 'Software Engineer';
  const cleanCity = String(city || '').trim();
  const qRole = encodeURIComponent(cleanRole);
  const qCity = encodeURIComponent(cleanCity);
  const naukriCitySlug = cleanCity
    ? encodeURIComponent(cleanCity.toLowerCase().replace(/\s+/g, '-'))
    : 'india';
  const qCombined = encodeURIComponent([cleanRole, cleanCity].filter(Boolean).join(' '));

  return [
    {
      platform: 'LinkedIn',
      note: 'Opens last 24h search in new tab (no scraping)',
      url: `https://www.linkedin.com/jobs/search/?keywords=${qRole}&location=${qCity}&f_TPR=r86400`,
    },
    {
      platform: 'Naukri',
      note: 'Opens recent role/city search in new tab',
      url: `https://www.naukri.com/jobs-in-${naukriCitySlug}?k=${qRole}&jobAge=1`,
    },
    {
      platform: 'Indeed',
      note: 'Opens last 24h search in new tab',
      url: `https://www.indeed.com/jobs?q=${qRole}&l=${qCity}&fromage=1`,
    },
    {
      platform: 'Wellfound',
      note: 'Opens Wellfound jobs search in new tab',
      url: `https://wellfound.com/jobs?query=${qCombined}`,
    },
    {
      platform: 'X / Twitter',
      note: 'Opens hiring posts search in new tab',
      url: `https://x.com/search?q=${encodeURIComponent(`${cleanRole} ${cleanCity} hiring`.trim())}&f=live`,
    },
  ];
}
