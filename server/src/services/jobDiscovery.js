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
];

const ROBOTS_CACHE = new Map();
const ROBOTS_CACHE_TTL_MS = 30 * 60 * 1000;

export function stripHtmlTags(raw = '') {
  return String(raw || '')
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;/gi, "'")
    .replace(/&nbsp;/gi, ' ')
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

export function parseWeWorkRemotelyRss(xml = '') {
  const items = [];
  const itemMatches = String(xml || '').matchAll(/<item>([\s\S]*?)<\/item>/gi);
  for (const match of itemMatches) {
    const block = match[1];
    const readTag = (tag) => {
      const m = block.match(new RegExp(`<${tag}[^>]*>(?:<!\\[CDATA\\[)?([\\s\\S]*?)(?:\\]\\]>)?<\\/${tag}>`, 'i'));
      return m ? m[1].trim() : '';
    };
    const rawTitle = stripHtmlTags(readTag('title'));
    const colonIdx = rawTitle.indexOf(':');
    const company = colonIdx > 0 ? rawTitle.slice(0, colonIdx).trim() : 'WeWorkRemotely';
    const title = colonIdx > 0 ? rawTitle.slice(colonIdx + 1).trim() : rawTitle;
    const link = readTag('link');
    const description = stripHtmlTags(readTag('description'));
    const pubDate = readTag('pubDate');

    if (link && title) {
      items.push({
        platform: 'weworkremotely',
        company,
        title,
        link,
        location: 'Remote',
        description,
        postedDate: pubDate ? new Date(pubDate) : null,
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

/**
 * Fetch and normalize jobs for a single Source configuration.
 */
export async function fetchJobsForSource(source, { fetchImpl = safeFetch, skipRobots = false } = {}) {
  const slug = encodeURIComponent(String(source.companyIdentifier || '').trim());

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
      const res = await fetchDiscoveryUrl(`https://remotive.com/api/remote-jobs${kw}`, {
        fetchImpl,
        skipRobots,
      });
      return parseRemotiveJobs(JSON.parse(res.text));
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

  processed.sort((a, b) => b.matchScore - a.matchScore);
  return processed;
}

/**
 * Run discovery for all enabled sources of a specific user and store encrypted DiscoveredJob docs.
 */
export async function runDiscoveryForUser({
  userId,
  sourceIds = null,
  fetchImpl = safeFetch,
  delayMs = 300,
}) {
  const user = await User.findById(userId).select('+dataKeyCiphertext').lean();
  if (!user) throw ApiError.notFound('User not found.');
  const dek = decryptDataKey(user.dataKeyCiphertext);

  const [sourceDocs, profileDoc, masterDoc, dealbreakers] = await Promise.all([
    Source.find({
      userId,
      enabled: true,
      ...(Array.isArray(sourceIds) && sourceIds.length > 0 ? { _id: { $in: sourceIds } } : {}),
    }),
    Profile.findOne({ userId }).lean(),
    Resume.findOne({ userId, isMaster: true }).lean(),
    DealbreakerConfig.findOne({ userId }).lean(),
  ]);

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

      let storedCount = 0;
      for (const item of filtered) {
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
  platforms = ['remotive', 'remoteok', 'weworkremotely', 'hn_hiring'],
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
  }).slice(0, 60);

  return { jobs, sourceStatuses };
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
