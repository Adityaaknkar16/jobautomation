import crypto from 'node:crypto';
import sanitizeHtml from 'sanitize-html';
import {
  canonicalizeJobUrl,
  computeCanonicalUrlHash,
  computeJdFingerprint,
} from '../duplicateDetector.js';
import { inferDiscoveredJobTaxonomy } from '../fieldCrypto.js';
import { extractJdKeywords } from '../resumeTailor.js';

export const TITLE_ALIASES = new Map([
  ['sde', 'software developer'],
  ['swe', 'software engineer'],
  ['dev', 'developer'],
  ['engr', 'engineer'],
  ['eng', 'engineer'],
  ['prog', 'programmer'],
  ['programmer', 'developer'],
  ['fullstack', 'full stack'],
  ['full-stack', 'full stack'],
  ['frontend', 'front end'],
  ['front-end', 'front end'],
  ['fe', 'front end'],
  ['backend', 'back end'],
  ['back-end', 'back end'],
  ['be', 'back end'],
  ['ml', 'machine learning'],
  ['ai', 'artificial intelligence'],
  ['qa', 'quality assurance'],
  ['sdet', 'software development engineer in test'],
  ['ui/ux', 'ui ux'],
  ['ux/ui', 'ui ux'],
]);

const SENIORITY_RULES = [
  { level: 'intern', pattern: /\b(intern(?:ship)?|trainee|apprentice|co-?op)\b/i },
  { level: 'junior', pattern: /\b(junior|jr\.?|fresher|entry[\s-]?level|new\s+grad|graduate)\b/i },
  { level: 'staff', pattern: /\b(staff|principal|distinguished|fellow)\b/i },
  { level: 'lead', pattern: /\b(tech\s*lead|team\s*lead|lead\b|architect)\b/i },
  { level: 'manager', pattern: /\b(engineering\s*manager|manager|director|vp|vice\s+president|head\s+of)\b/i },
  { level: 'senior', pattern: /\b(senior|sr\.?|sde[\s-]*(?:3|iii)|iii)\b/i },
  { level: 'mid', pattern: /\b(mid[\s-]?level|intermediate|sde[\s-]*(?:2|ii)|ii)\b/i },
];

const STRIP_LEVEL_WORDS =
  /(?<!\.)\b(intern(?:ship)?|trainee|apprentice|fresher|entry[\s-]?level|new\s+grad|junior|jr|mid[\s-]?level|intermediate|senior|sr|staff|principal|distinguished|lead|architect|i{1,3}|iv)\b\.?/gi;

export function decodeNumericEntity(rawCodePoint, radix) {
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
    .replace(/&#(\d+);/gi, (_, dec) => decodeNumericEntity(dec, 10))
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&apos;/gi, "'")
    .replace(/&#39;/gi, "'")
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/\s+/g, ' ')
    .trim();
}

export function sanitizeJobHtml(rawHtml = '') {
  const raw = String(rawHtml || '').trim();
  if (!raw) return '';
  return sanitizeHtml(raw, {
    allowedTags: [
      'p',
      'br',
      'ul',
      'ol',
      'li',
      'strong',
      'b',
      'em',
      'i',
      'h2',
      'h3',
      'h4',
      'a',
      'blockquote',
      'code',
      'pre',
    ],
    allowedAttributes: {
      a: ['href', 'rel', 'target'],
    },
    allowedSchemes: ['http', 'https'],
    transformTags: {
      a: sanitizeHtml.simpleTransform('a', {
        target: '_blank',
        rel: 'noopener noreferrer',
      }),
    },
  }).trim();
}

/**
 * Normalize job title using alias map and extract seniority level separately.
 */
export function normalizeTitleAndSeniority(rawTitle = '') {
  const raw = String(rawTitle || '').trim();
  if (!raw) {
    return { normalizedTitle: '', seniority: null, levelTag: null };
  }

  let seniority = null;
  for (const rule of SENIORITY_RULES) {
    if (rule.pattern.test(raw)) {
      seniority = rule.level;
      break;
    }
  }

  let cleaned = raw
    .replace(/\([^)]*\)/g, ' ')
    .replace(/\[[^\]]*\]/g, ' ')
    .replace(/[,|/–—-]+/g, ' ')
    .toLowerCase();

  // Handle "sde-1", "sde-2", "software engineer 2"
  const numLevelMatch = cleaned.match(/\b(sde|swe|engineer|developer)[\s-]*([1234])\b/i);
  if (!seniority && numLevelMatch) {
    const lvl = Number(numLevelMatch[2]);
    seniority = lvl <= 1 ? 'junior' : lvl === 2 ? 'mid' : 'senior';
  }
  cleaned = cleaned.replace(/\b(sde|swe|engineer|developer)[\s-]*([1234])\b/gi, '$1');

  cleaned = cleaned
    .replace(STRIP_LEVEL_WORDS, ' ')
    .replace(/(?:^|\s)\.+(?=\s|$)/g, ' ')
    .replace(/^[\s:;]+|[\s:;]+$/g, '')
    .replace(/^\.+(?!net\b)/i, '')
    .replace(/\s+/g, ' ')
    .trim();

  const words = cleaned
    .split(/\s+/)
    .map((w) => TITLE_ALIASES.get(w) || w)
    .join(' ')
    .replace(/\s+/g, ' ')
    .trim();

  return {
    normalizedTitle: words || raw.toLowerCase(),
    seniority,
  };
}

export function extractDomainFromUrl(rawUrl = '') {
  try {
    const hostname = new URL(rawUrl).hostname.toLowerCase().replace(/^www\./, '');
    return hostname || '';
  } catch {
    return '';
  }
}

export function parseSalaryDetails({
  salaryText = '',
  salaryMin = null,
  salaryMax = null,
  currency = null,
  salaryPeriod = null,
} = {}) {
  const normalizeNum = (n) => {
    if (n === null || n === undefined || n === '') return null;
    const num = Number(n);
    return Number.isFinite(num) && num >= 0 ? num : null;
  };

  let minVal = normalizeNum(salaryMin);
  let maxVal = normalizeNum(salaryMax);
  let cur = currency ? String(currency).trim().toUpperCase() : null;
  let period = ['year', 'month', 'hour'].includes(salaryPeriod) ? salaryPeriod : null;

  const text = String(salaryText || '').trim();
  if ((minVal === null && maxVal === null) && text) {
    if (/₹|\bINR\b|\bRs\.?\b|\bLPA\b|\blakhs?\b/i.test(text)) cur = cur || 'INR';
    else if (/\$|\bUSD\b/i.test(text)) cur = cur || 'USD';
    else if (/€|\bEUR\b/i.test(text)) cur = cur || 'EUR';
    else if (/£|\bGBP\b/i.test(text)) cur = cur || 'GBP';

    if (/\/\s*h(?:ou)?r\b|\bper\s+hour\b|\bhourly\b/i.test(text)) period = 'hour';
    else if (/\/\s*mo(?:nth)?\b|\bper\s+month\b|\bmonthly\b/i.test(text)) period = 'month';
    else if (/\/\s*y(?:ea)?r\b|\bper\s+annum\b|\bp\.a\.\b|\bannual(?:ly)?\b|\bLPA\b/i.test(text)) {
      period = 'year';
    }

    const lpaMatch = text.match(
      /(\d+(?:\.\d+)?)\s*(?:[-–to]+\s*(\d+(?:\.\d+)?))?\s*(?:LPA|lakhs?(?:\s*p\.?a\.?)?)/i
    );
    if (lpaMatch) {
      minVal = Math.round(Number(lpaMatch[1]) * 100_000);
      maxVal = lpaMatch[2] ? Math.round(Number(lpaMatch[2]) * 100_000) : minVal;
      cur = 'INR';
      period = 'year';
    } else {
      const kRange = text.match(/(\d{2,4})\s*k\s*(?:[-–to]+\s*(\d{2,4})\s*k)?/i);
      if (kRange) {
        minVal = Number(kRange[1]) * 1000;
        maxVal = kRange[2] ? Number(kRange[2]) * 1000 : minVal;
        period = period || 'year';
      } else {
        const cleanedNums = (text.replace(/,/g, '').match(/\b\d{4,9}\b/g) || [])
          .map(Number)
          .filter((n) => Number.isFinite(n) && n >= 1000);
        if (cleanedNums.length >= 2) {
          minVal = Math.min(cleanedNums[0], cleanedNums[1]);
          maxVal = Math.max(cleanedNums[0], cleanedNums[1]);
        } else if (cleanedNums.length === 1) {
          minVal = cleanedNums[0];
          maxVal = cleanedNums[0];
        }
      }
    }
  }

  if (minVal !== null && maxVal !== null && minVal > maxVal) {
    const tmp = minVal;
    minVal = maxVal;
    maxVal = tmp;
  }

  return {
    salaryMin: minVal,
    salaryMax: maxVal,
    currency: minVal !== null || maxVal !== null ? cur || null : null,
    salaryPeriod: minVal !== null || maxVal !== null ? period || 'year' : null,
  };
}

export function parseExperienceRange(text = '') {
  const str = String(text || '');
  const rangeMatch = str.match(/(\d{1,2})\s*(?:-|–|to)\s*(\d{1,2})\s*\+?\s*(?:years?|yrs?)\b/i);
  if (rangeMatch) {
    const a = Number(rangeMatch[1]);
    const b = Number(rangeMatch[2]);
    return { experienceMin: Math.min(a, b), experienceMax: Math.max(a, b) };
  }
  const singleMatch = str.match(
    /(?:minimum|at\s+least|min\.?)?\s*(\d{1,2})\s*\+\s*(?:years?|yrs?)\s*(?:of\s+)?(?:experience|exp)?/i
  );
  if (singleMatch) {
    return { experienceMin: Number(singleMatch[1]), experienceMax: null };
  }
  const fresherMatch = /\b(0\s*[-–]\s*[12]\s*(?:years?|yrs?)|fresher)\b/i.test(str);
  if (fresherMatch) {
    return { experienceMin: 0, experienceMax: 1 };
  }
  return { experienceMin: null, experienceMax: null };
}

/**
 * Compute normalized 5-word shingles for fuzzy duplicate/repost detection across sites.
 */
export function buildDescriptionShingles(text = '', shingleSize = 5) {
  const tokens = String(text || '')
    .toLowerCase()
    .replace(/[^a-z0-9\s]+/g, ' ')
    .trim()
    .split(/\s+/)
    .filter(Boolean);

  if (tokens.length < shingleSize) {
    return { shingles: [], shingleHash: '' };
  }

  const uniqueHashes = new Set();
  const limit = Math.min(tokens.length - shingleSize + 1, 200);
  for (let i = 0; i < limit; i += 1) {
    const gram = tokens.slice(i, i + shingleSize).join(' ');
    const h = crypto.createHash('sha1').update(gram).digest('hex').slice(0, 10);
    uniqueHashes.add(h);
  }

  const sorted = Array.from(uniqueHashes).sort();
  const sampled = sorted.slice(0, 32);
  const shingleHash =
    sampled.length > 0
      ? crypto.createHash('sha256').update(sampled.join(',')).digest('hex').slice(0, 32)
      : '';

  return { shingles: sampled, shingleHash };
}

export function shingleSimilarity(shinglesA = [], shinglesB = []) {
  if (!Array.isArray(shinglesA) || !Array.isArray(shinglesB) || shinglesA.length === 0 || shinglesB.length === 0) {
    return 0;
  }
  const setA = new Set(shinglesA);
  const setB = new Set(shinglesB);
  let intersection = 0;
  for (const item of setA) {
    if (setB.has(item)) intersection += 1;
  }
  const union = setA.size + setB.size - intersection;
  return union > 0 ? intersection / union : 0;
}

export function inferCountryFromLocation(locationStr = '', fallbackText = '') {
  const blob = `${locationStr} ${fallbackText}`.toLowerCase();
  if (
    /\b(india|bengaluru|bangalore|pune|mumbai|hyderabad|chennai|delhi|ncr|noida|gurugram|gurgaon|kolkata)\b/i.test(
      blob
    )
  ) {
    return 'India';
  }
  if (/\b(united states|usa|\bus\b|san francisco|new york|austin|seattle|boston|california)\b/i.test(blob)) {
    return 'United States';
  }
  if (/\b(united kingdom|\buk\b|london|manchester)\b/i.test(blob)) return 'United Kingdom';
  if (/\b(germany|berlin|munich|hamburg|frankfurt)\b/i.test(blob)) return 'Germany';
  if (/\b(canada|toronto|vancouver|montreal)\b/i.test(blob)) return 'Canada';
  if (/\b(singapore)\b/i.test(blob)) return 'Singapore';
  if (/\b(netherlands|amsterdam)\b/i.test(blob)) return 'Netherlands';
  if (/\b(australia|sydney|melbourne)\b/i.test(blob)) return 'Australia';
  if (/\b(worldwide|anywhere|global)\b/i.test(blob)) return 'Worldwide';
  return '';
}

export function normalizeEmploymentType(rawType = '', title = '') {
  const blob = `${rawType} ${title}`.toLowerCase();
  if (/\b(intern(?:ship)?|trainee|apprentice|co-?op)\b/i.test(blob)) return 'internship';
  if (/\b(contract|freelance|consultant|temp)\b/i.test(blob)) return 'contract';
  if (/\b(part[\s-]?time)\b/i.test(blob)) return 'part_time';
  if (/\b(full[\s-]?time|permanent)\b/i.test(blob)) return 'full_time';
  return null;
}

/**
 * Build a complete Section-3 NormalizedJob record from adapter RawJob output.
 * Missing fields remain null (never fabricated).
 */
export function normalizeRawJob(raw = {}, { now = new Date() } = {}) {
  const title = String(raw.title || '').trim();
  const applyUrl = String(raw.applyUrl || raw.link || '').trim();
  const canonicalUrl = canonicalizeJobUrl(raw.canonicalUrl || applyUrl);
  const canonicalUrlHash = computeCanonicalUrlHash(canonicalUrl);

  const rawHtml = raw.descriptionHtml || '';
  const descriptionHtmlSanitized = rawHtml ? sanitizeJobHtml(rawHtml) : '';
  const descriptionText = stripHtmlTags(raw.descriptionText || raw.description || rawHtml || '');

  const { normalizedTitle, seniority: parsedSeniority } = normalizeTitleAndSeniority(title);
  const seniority = raw.seniority || parsedSeniority || null;

  const locations = Array.isArray(raw.locations)
    ? raw.locations.map((l) => String(l || '').trim()).filter(Boolean)
    : raw.location
      ? String(raw.location)
          .split(/\s*[;|]\s*/)
          .map((l) => l.trim())
          .filter(Boolean)
      : [];
  const locationJoined = locations.join(', ');

  const taxonomy = inferDiscoveredJobTaxonomy({
    title,
    location: locationJoined,
    description: descriptionText,
    commitment: raw.commitment || '',
    employmentType: raw.employmentType || '',
    workplaceType: raw.workplaceType || raw.remoteType || '',
  });

  const remoteTypeMap = { remote: 'remote', hybrid: 'hybrid', wfo: 'onsite', unknown: 'unknown' };
  const remoteType =
    raw.remoteType && ['onsite', 'hybrid', 'remote', 'unknown'].includes(raw.remoteType)
      ? raw.remoteType
      : remoteTypeMap[taxonomy.workMode] || 'unknown';

  const company = String(raw.company || '').trim();
  const companyDomain = String(raw.companyDomain || extractDomainFromUrl(applyUrl) || '').toLowerCase();
  const country =
    String(raw.country || '').trim() ||
    (taxonomy.region === 'india'
      ? 'India'
      : taxonomy.region === 'worldwide'
        ? 'Worldwide'
        : inferCountryFromLocation(locationJoined, descriptionText.slice(0, 300)));

  const salaryInfo = parseSalaryDetails({
    salaryText: raw.salaryRangeText || '',
    salaryMin: raw.salaryMin ?? null,
    salaryMax: raw.salaryMax ?? null,
    currency: raw.currency ?? null,
    salaryPeriod: raw.salaryPeriod ?? null,
  });

  const expParsed = parseExperienceRange(`${title}\n${descriptionText}`);
  const experienceMin = raw.experienceMin ?? expParsed.experienceMin;
  const experienceMax = raw.experienceMax ?? expParsed.experienceMax;

  const skills = Array.from(
    new Set([
      ...(Array.isArray(raw.skills) ? raw.skills : []),
      ...extractJdKeywords(`${title}\n${descriptionText}`, 25),
    ])
  ).slice(0, 30);

  const jdFingerprint = computeJdFingerprint(descriptionText);
  const { shingles, shingleHash } = buildDescriptionShingles(descriptionText);

  const dedupeKey = crypto
    .createHash('sha256')
    .update(
      `${company.toLowerCase().replace(/[^a-z0-9]/g, '')}|${normalizedTitle}|${locationJoined
        .toLowerCase()
        .replace(/\s+/g, ' ')}`
    )
    .digest('hex')
    .slice(0, 32);

  const rawHash = crypto
    .createHash('sha256')
    .update(`${title}|${company}|${locationJoined}|${descriptionText}|${salaryInfo.salaryMin ?? ''}|${salaryInfo.salaryMax ?? ''}`)
    .digest('hex');

  const postedAt = raw.postedAt || raw.postedDate ? new Date(raw.postedAt || raw.postedDate) : null;
  const validThrough = raw.validThrough ? new Date(raw.validThrough) : null;

  return {
    title,
    normalizedTitle,
    company: company || 'Unknown Company',
    companyDomain,
    locations,
    location: locationJoined,
    remoteType,
    country,
    salaryMin: salaryInfo.salaryMin,
    salaryMax: salaryInfo.salaryMax,
    currency: salaryInfo.currency,
    salaryPeriod: salaryInfo.salaryPeriod,
    salaryRangeText: String(raw.salaryRangeText || '').trim(),
    employmentType: normalizeEmploymentType(raw.employmentType || raw.commitment, title),
    seniority,
    experienceMin,
    experienceMax,
    skills,
    descriptionText,
    description: descriptionText,
    descriptionHtmlSanitized,
    applyUrl,
    link: applyUrl,
    canonicalUrl,
    canonicalUrlHash,
    dedupeKey,
    jdFingerprint,
    shingles,
    shingleHash,
    rawHash,
    source: raw.source || raw.platform || 'manual',
    platform: raw.platform || raw.source || 'manual',
    sourceJobId: String(raw.sourceJobId || raw.id || ''),
    postedAt: postedAt && !Number.isNaN(postedAt.getTime()) ? postedAt : null,
    postedDate: postedAt && !Number.isNaN(postedAt.getTime()) ? postedAt : null,
    validThrough: validThrough && !Number.isNaN(validThrough.getTime()) ? validThrough : null,
    firstSeenAt: now,
    lastSeenAt: now,
    status: raw.status === 'closed' ? 'closed' : 'open',
    confidence: raw.confidence || 'high',
    workMode: taxonomy.workMode,
    jobType: taxonomy.jobType,
    region: taxonomy.region,
    attribution: raw.attribution || '',
  };
}
