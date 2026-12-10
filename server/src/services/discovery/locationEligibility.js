import { z } from 'zod';
import { callAiCompletion } from '../aiProvider.js';
import { normalizeCityName } from '../storage/vocabularies.js';

export const INDIAN_CITY_KEYWORDS = [
  'bengaluru',
  'bangalore',
  'pune',
  'hyderabad',
  'mumbai',
  'navi mumbai',
  'thane',
  'chennai',
  'delhi',
  'new delhi',
  'delhi ncr',
  'ncr',
  'gurugram',
  'gurgaon',
  'noida',
  'greater noida',
  'kolkata',
  'ahmedabad',
  'jaipur',
  'kochi',
  'cochin',
  'thiruvananthapuram',
  'trivandrum',
  'indore',
  'chandigarh',
  'mohali',
  'coimbatore',
  'nagpur',
  'bhubaneswar',
  'mysuru',
  'mysore',
  'surat',
  'vadodara',
  'visakhapatnam',
  'vizag',
  'lucknow',
];

const INDIA_TEXT_REGEX = new RegExp(
  `\\b(${INDIAN_CITY_KEYWORDS.map((c) => c.replace(/\s+/g, '\\s+')).join('|')}|india|indian|bharat)\\b`,
  'i'
);

const WORLDWIDE_REGEX =
  /\b(worldwide|global|globally|anywhere\s+in\s+the\s+world|work\s+from\s+anywhere|wfa|fully\s+distributed|all\s+countries|any\s+country|international\s+remote)\b/i;

const APAC_REGEX = /\b(apac|asia[\s-]?pacific|south\s+asia|southeast\s+asia|asia)\b/i;
const EMEA_REGEX = /\b(emea|europe|european)\b/i;
const LATAM_REGEX = /\b(latam|latin\s+america|south\s+america)\b/i;
const NAMER_REGEX = /\b(north\s+america|namer|us\s*&\s*canada|americas)\b/i;

const COUNTRY_EXCLUSION_PATTERNS = [
  { code: 'US', regex: /\b(?:us|u\.s\.|usa|united\s+states)\s+only\b/i },
  { code: 'US', regex: /\bremote\b[^.\n]{0,20}\b(?:us|u\.s\.|usa|united\s+states)\b(?:\s+only)?(?!\s*(?:,|\/|&|\band\b|\bor\b)\s*(?:india|global|worldwide|apac|uk|canada))/i },
  { code: 'US', regex: /\b(?:us|u\.s\.|usa|united\s+states)[\s-]+based\s+only\b/i },
  { code: 'US', regex: /\bmust\s+(?:reside|live|be\s+(?:located|based))\s+in\s+(?:the\s+)?(?:us|u\.s\.|usa|united\s+states)\b/i },
  { code: 'US', regex: /\b(?:authorized|eligible)\s+to\s+work\s+in\s+(?:the\s+)?(?:us|u\.s\.|usa|united\s+states)\b/i },
  { code: 'US', regex: /\brequires?\s+(?:us|u\.s\.)\s+work\s+authorization\b/i },
  { code: 'EU', regex: /\b(?:eu|european\s+union|eea)\s+only\b/i },
  { code: 'EU', regex: /\bmust\s+(?:reside|live|be\s+(?:located|based))\s+in\s+(?:the\s+)?(?:eu|european\s+union|eea)\b/i },
  { code: 'EU', regex: /\b(?:right|eligible|authorized)\s+to\s+work\s+in\s+(?:the\s+)?(?:eu|european\s+union|eea)\b/i },
  { code: 'GB', regex: /\b(?:uk|u\.k\.|united\s+kingdom)\s+only\b/i },
  { code: 'GB', regex: /\bmust\s+(?:reside|live|be\s+(?:located|based))\s+in\s+(?:the\s+)?(?:uk|u\.k\.|united\s+kingdom)\b/i },
  { code: 'GB', regex: /\b(?:right|eligible|authorized)\s+to\s+work\s+in\s+(?:the\s+)?(?:uk|u\.k\.|united\s+kingdom)\b/i },
  { code: 'CA', regex: /\bcanada\s+only\b|\bmust\s+(?:reside|be\s+(?:located|based))\s+in\s+canada\b/i },
  { code: 'AU', regex: /\baustralia\s+only\b|\bmust\s+(?:reside|be\s+(?:located|based))\s+in\s+australia\b/i },
  { code: 'DE', regex: /\bgermany\s+only\b|\bmust\s+(?:reside|be\s+(?:located|based))\s+in\s+germany\b/i },
  { code: 'SG', regex: /\bsingapore\s+only\b|\bmust\s+(?:reside|be\s+(?:located|based))\s+in\s+singapore\b/i },
];

const NO_VISA_SPONSORSHIP_REGEX =
  /\b(no\s+visa\s+sponsorship|unable\s+to\s+sponsor|cannot\s+sponsor|without\s+(?:visa\s+)?sponsorship|sponsorship\s+(?:is\s+)?not\s+(?:available|offered|provided)|will\s+not\s+sponsor)\b/i;

const VISA_AVAILABLE_REGEX =
  /\b(visa\s+sponsorship(?:\s+(?:is\s+)?(?:available|provided|offered))?|relocation\s+(?:package|support|assistance|provided)|will\s+sponsor\s+visa)\b/i;

const COUNTRY_NAME_TO_ISO = new Map([
  ['india', 'IN'],
  ['united states', 'US'],
  ['usa', 'US'],
  ['us', 'US'],
  ['u.s.', 'US'],
  ['united kingdom', 'GB'],
  ['uk', 'GB'],
  ['canada', 'CA'],
  ['germany', 'DE'],
  ['singapore', 'SG'],
  ['australia', 'AU'],
  ['france', 'FR'],
  ['netherlands', 'NL'],
  ['ireland', 'IE'],
  ['japan', 'JP'],
  ['uae', 'AE'],
]);

const TIMEZONE_NAMED_BANDS = [
  { regex: /\b(?:ist|india\s+standard\s+time)\b/i, raw: 'IST (UTC+5:30)', min: 5.5, max: 5.5 },
  { regex: /\b(?:est|edt|eastern\s+time|us\s+eastern)\b/i, raw: 'EST/EDT (UTC-5 to -4)', min: -5, max: -4 },
  { regex: /\b(?:pst|pdt|pacific\s+time|us\s+pacific)\b/i, raw: 'PST/PDT (UTC-8 to -7)', min: -8, max: -7 },
  { regex: /\b(?:cst|cdt|central\s+time)\b/i, raw: 'CST/CDT (UTC-6 to -5)', min: -6, max: -5 },
  { regex: /\b(?:mst|mdt|mountain\s+time)\b/i, raw: 'MST/MDT (UTC-7 to -6)', min: -7, max: -6 },
  { regex: /\b(?:cet|cest|central\s+european)\b/i, raw: 'CET/CEST (UTC+1 to +2)', min: 1, max: 2 },
  { regex: /\b(?:bst|wet)\b/i, raw: 'GMT/BST (UTC+0 to +1)', min: 0, max: 1 },
  { regex: /\b(?:sgt|singapore\s+time)\b/i, raw: 'SGT (UTC+8)', min: 8, max: 8 },
  { regex: /\b(?:aest|sydney\s+time)\b/i, raw: 'AEST (UTC+10)', min: 10, max: 10 },
];

export const aiEligibilityZodSchema = z.object({
  regionsAllowed: z.array(z.string().trim().max(40)).max(10).default([]),
  countriesAllowed: z.array(z.string().trim().max(10)).max(20).default([]),
  countriesExcluded: z.array(z.string().trim().max(10)).max(20).default([]),
  timezoneRaw: z.string().trim().max(80).default(''),
  timezoneMinOffset: z.number().min(-12).max(14).nullable().default(null),
  timezoneMaxOffset: z.number().min(-12).max(14).nullable().default(null),
  relocationOrVisa: z
    .enum(['none', 'not_sponsored', 'sponsorship_available', 'relocation_required', 'unknown'])
    .default('unknown'),
  reasonPhrase: z.string().trim().max(180).default(''),
});

/**
 * Extract timezone range details from job location/description text.
 */
export function parseTimezoneRequirement(text = '') {
  const str = String(text || '');

  // Pattern 1: GMT+/-3, UTC±2, GMT +/- 4
  const symMatch = str.match(/\b(?:gmt|utc)\s*(?:\+\/-|±)\s*(\d{1,2}(?:\.\d+)?)\b/i);
  if (symMatch) {
    const span = Number(symMatch[1]);
    return {
      raw: symMatch[0].trim(),
      minOffsetHours: -span,
      maxOffsetHours: span,
      explicitBand: true,
    };
  }

  // Pattern 2: UTC-5 to UTC+2, GMT+1 - GMT+3
  const rangeMatch = str.match(
    /\b(?:gmt|utc)\s*([+-]\d{1,2}(?::\d{2})?)\s*(?:to|-|–|—)\s*(?:gmt|utc)?\s*([+-]\d{1,2}(?::\d{2})?)\b/i
  );
  if (rangeMatch) {
    const parseOff = (token) => {
      const [h, m] = String(token).split(':');
      const sign = String(token).startsWith('-') ? -1 : 1;
      const hrs = Math.abs(Number(h));
      const mins = m ? Number(m) / 60 : 0;
      return sign * (hrs + mins);
    };
    const a = parseOff(rangeMatch[1]);
    const b = parseOff(rangeMatch[2]);
    return {
      raw: rangeMatch[0].trim(),
      minOffsetHours: Math.min(a, b),
      maxOffsetHours: Math.max(a, b),
      explicitBand: true,
    };
  }

  for (const band of TIMEZONE_NAMED_BANDS) {
    if (band.regex.test(str)) {
      return {
        raw: band.raw,
        minOffsetHours: band.min,
        maxOffsetHours: band.max,
        explicitBand: true,
      };
    }
  }

  if (EMEA_REGEX.test(str) && !WORLDWIDE_REGEX.test(str)) {
    return {
      raw: 'EMEA (UTC+0 to UTC+3)',
      minOffsetHours: 0,
      maxOffsetHours: 3,
      explicitBand: false,
    };
  }

  return null;
}

/**
 * Compute daily working-hour overlap between India IST (09:30-18:30 IST = 04:00-13:00 UTC)
 * and the target timezone band's local business hours (09:00-18:00 local).
 */
export function computeIstOverlapHours(timezoneRange) {
  if (!timezoneRange || timezoneRange.minOffsetHours === null || timezoneRange.maxOffsetHours === null) {
    return 9;
  }
  const istStartUtc = 4.0; // 09:30 IST
  const istEndUtc = 13.0; // 18:30 IST

  let bestOverlap = 0;
  const step = 0.5;
  for (let off = timezoneRange.minOffsetHours; off <= timezoneRange.maxOffsetHours + 0.01; off += step) {
    // 09:00-18:00 local in UTC
    const targetStart = 9 - off;
    const targetEnd = 18 - off;
    for (const shift of [-24, 0, 24]) {
      const s = Math.max(istStartUtc, targetStart + shift);
      const e = Math.min(istEndUtc, targetEnd + shift);
      if (e > s) bestOverlap = Math.max(bestOverlap, e - s);
    }
  }
  return Number(bestOverlap.toFixed(1));
}

function normalizeStructuredLocationsList(job = {}) {
  const out = [];
  if (Array.isArray(job.locations)) {
    for (const l of job.locations) {
      if (!l) continue;
      if (typeof l === 'string') {
        const clean = l.trim();
        if (clean) out.push({ city: normalizeCityName(clean), country: COUNTRY_NAME_TO_ISO.get(clean.toLowerCase()) || '', raw: clean, remote: /remote/i.test(clean) });
      } else if (typeof l === 'object') {
        out.push({
          city: normalizeCityName(l.city || ''),
          state: String(l.state || '').trim(),
          country: String(l.country || '').trim().toUpperCase(),
          remote: Boolean(l.remote),
          raw: [l.city, l.state, l.country].filter(Boolean).join(', '),
        });
      }
    }
  }
  return out;
}

/**
 * Layer 1 + Layer 2 deterministic structured eligibility extraction (ATS fields first, rules/regex second).
 */
export function extractJobEligibility(job = {}) {
  const structuredLocs = normalizeStructuredLocationsList(job);
  const rawLocationText = [
    job.location || '',
    ...structuredLocs.map((l) => l.raw),
    job.country || '',
  ]
    .filter(Boolean)
    .join(' · ');

  const desc = String(job.descriptionText || job.description || '');
  const title = String(job.title || '');
  const fullText = `${title}\n${rawLocationText}\n${desc.slice(0, 4000)}`;
  const locAndTitle = `${title} ${rawLocationText}`;

  const remoteFlag =
    job.remoteType === 'remote' ||
    job.workMode === 'remote' ||
    /\b(remote|work\s+from\s+home|wfh|telecommute|distributed)\b/i.test(`${rawLocationText} ${job.workplaceType || ''}`) ||
    structuredLocs.some((l) => l.remote);
  const hybridFlag =
    job.remoteType === 'hybrid' ||
    job.workMode === 'hybrid' ||
    /\bhybrid\b/i.test(`${locAndTitle} ${job.workplaceType || ''}`);
  const onsiteFlag =
    job.remoteType === 'onsite' ||
    job.workMode === 'wfo' ||
    (!remoteFlag && !hybridFlag && rawLocationText.trim().length > 0);

  const regionsAllowed = new Set();
  const countriesAllowed = new Set();
  const countriesExcluded = new Set();
  let reasonPhrase = '';
  let confidence = 'high';

  for (const loc of structuredLocs) {
    if (loc.country) {
      countriesAllowed.add(loc.country.length === 2 ? loc.country : COUNTRY_NAME_TO_ISO.get(loc.country.toLowerCase()) || loc.country);
    }
    if (loc.city && INDIAN_CITY_KEYWORDS.includes(loc.city.toLowerCase())) {
      countriesAllowed.add('IN');
    }
  }

  const mentionsIndia =
    countriesAllowed.has('IN') ||
    INDIA_TEXT_REGEX.test(rawLocationText) ||
    /\b(?:remote\s*[-–—:,/]?\s*india|india\s+remote|work\s+from\s+home[^.\n]{0,20}india|based\s+in\s+india|bengaluru|bangalore|hyderabad|pune|mumbai|chennai|noida|gurugram|gurgaon)\b/i.test(
      fullText
    );
  if (mentionsIndia) {
    countriesAllowed.add('IN');
  }

  if (WORLDWIDE_REGEX.test(fullText)) {
    regionsAllowed.add('GLOBAL');
  }
  if (APAC_REGEX.test(locAndTitle) || /\b(?:remote|open|hire|hiring|team)[^.\n]{0,30}\b(?:apac|asia[\s-]?pacific)\b/i.test(fullText)) {
    regionsAllowed.add('APAC');
  }
  if (EMEA_REGEX.test(locAndTitle) || /\b(?:remote|hours|overlap|located)[^.\n]{0,30}\b(?:emea|europe)\b/i.test(fullText)) {
    regionsAllowed.add('EMEA');
  }
  if (LATAM_REGEX.test(locAndTitle)) regionsAllowed.add('LATAM');
  if (NAMER_REGEX.test(locAndTitle)) regionsAllowed.add('NAMER');

  // Detect explicit country restrictions (e.g. "Remote, US only", "must reside in EU")
  let hasExplicitExclusion = false;
  for (const rule of COUNTRY_EXCLUSION_PATTERNS) {
    const m = fullText.match(rule.regex);
    if (m) {
      // Do not treat as excluding India if posting explicitly mentions India or Worldwide too
      if (!mentionsIndia && !regionsAllowed.has('GLOBAL')) {
        hasExplicitExclusion = true;
        if (!reasonPhrase) {
          reasonPhrase = `Why: says '${m[0].trim()}'`;
        }
        countriesExcluded.add('IN');
        countriesAllowed.add(rule.code);
      }
    }
  }

  // Detect visa / relocation signals
  let relocationOrVisa = 'none';
  if (NO_VISA_SPONSORSHIP_REGEX.test(fullText)) {
    relocationOrVisa = 'not_sponsored';
    if (!reasonPhrase && !mentionsIndia && !regionsAllowed.has('GLOBAL')) {
      const m = fullText.match(NO_VISA_SPONSORSHIP_REGEX);
      reasonPhrase = `Why: says '${m ? m[0].trim() : 'no visa sponsorship'}'`;
    }
  } else if (VISA_AVAILABLE_REGEX.test(fullText)) {
    relocationOrVisa = 'sponsorship_available';
  } else if (onsiteFlag && countriesAllowed.size > 0 && !mentionsIndia) {
    relocationOrVisa = 'relocation_required';
  }

  // Parse non-India remote location like "Remote - USA", "US Remote"
  if (!mentionsIndia && !regionsAllowed.has('GLOBAL') && !regionsAllowed.has('APAC')) {
    const locOnly = rawLocationText.trim();
    if (/^(?:remote\s*[-–—,:]\s*(?:us|usa|u\.s\.|united states|uk|canada)|(?:us|usa|u\.s\.)\s+remote)$/i.test(locOnly)) {
      hasExplicitExclusion = true;
      const matched = locOnly;
      if (!reasonPhrase) reasonPhrase = `Why: says '${matched}'`;
      countriesExcluded.add('IN');
    }
  }

  const timezoneRange = parseTimezoneRequirement(`${rawLocationText}\n${desc.slice(0, 2500)}`);

  if (!rawLocationText.trim() && !remoteFlag && !mentionsIndia && regionsAllowed.size === 0 && !hasExplicitExclusion && !timezoneRange) {
    confidence = 'low';
  } else if (
    remoteFlag &&
    !mentionsIndia &&
    regionsAllowed.size === 0 &&
    !hasExplicitExclusion &&
    !timezoneRange &&
    countriesAllowed.size === 0 &&
    desc.length < 160
  ) {
    confidence = 'medium';
  }

  if (
    !reasonPhrase &&
    remoteFlag &&
    !mentionsIndia &&
    regionsAllowed.has('GLOBAL')
  ) {
    reasonPhrase = 'Open worldwide remote';
  } else if (!reasonPhrase && mentionsIndia) {
    reasonPhrase = remoteFlag ? 'Remote open to India' : 'Located in India';
  } else if (!reasonPhrase && regionsAllowed.has('APAC')) {
    reasonPhrase = 'Open to APAC region';
  } else if (!reasonPhrase && timezoneRange) {
    reasonPhrase = `Requires ${timezoneRange.raw} hours`;
  } else if (!reasonPhrase && regionsAllowed.has('EMEA')) {
    reasonPhrase = 'EMEA region / timezone overlap';
  }

  // Ambiguity check: no structured country, no explicit region, not clearly India/Global, with vague wording
  if (
    confidence === 'high' &&
    !mentionsIndia &&
    !hasExplicitExclusion &&
    regionsAllowed.size === 0 &&
    !timezoneRange &&
    countriesAllowed.size === 0
  ) {
    confidence = 'low';
  }

  return {
    regionsAllowed: Array.from(regionsAllowed),
    countriesAllowed: Array.from(countriesAllowed),
    countriesExcluded: Array.from(countriesExcluded),
    timezoneRange: timezoneRange
      ? {
          raw: timezoneRange.raw,
          minOffsetHours: timezoneRange.minOffsetHours,
          maxOffsetHours: timezoneRange.maxOffsetHours,
          explicitBand: Boolean(timezoneRange.explicitBand),
        }
      : { raw: '', minOffsetHours: null, maxOffsetHours: null, explicitBand: false },
    relocationOrVisa,
    confidence,
    reasonPhrase: reasonPhrase || '',
    hasExplicitExclusion,
    isRemote: remoteFlag,
    isHybrid: hybridFlag,
    isOnsite: onsiteFlag,
    locationText: rawLocationText,
  };
}

/**
 * Layer 3 AI extraction fallback for ambiguous location text using strict Zod schema validation.
 */
export async function extractEligibilityWithAiFallback({
  job = {},
  userId = null,
  userDek = null,
  fetchImpl = undefined,
} = {}) {
  const baseline = extractJobEligibility(job);
  if (baseline.confidence !== 'low' || !userId || !userDek) {
    return baseline;
  }

  try {
    const res = await callAiCompletion({
      userId,
      userDek,
      privacyMode: true,
      feature: 'tailor',
      expectJson: true,
      temperature: 0.1,
      fetchImpl,
      systemPrompt: `Extract job geographic & visa eligibility from posting text. Return JSON ONLY matching:
{
  "regionsAllowed": string[],
  "countriesAllowed": string[],
  "countriesExcluded": string[],
  "timezoneRaw": string,
  "timezoneMinOffset": number | null,
  "timezoneMaxOffset": number | null,
  "relocationOrVisa": "none" | "not_sponsored" | "sponsorship_available" | "relocation_required" | "unknown",
  "reasonPhrase": string
}
Use ISO-3166 alpha-2 country codes (IN, US, GB, DE, etc.) and regions like GLOBAL, APAC, EMEA, LATAM.`,
      userPrompt: `Title: ${job.title || ''}\nLocation: ${job.location || ''}\nDescription: ${String(
        job.descriptionText || job.description || ''
      ).slice(0, 1500)}`,
    });

    const parsed = aiEligibilityZodSchema.safeParse(res?.json || {});
    if (!parsed.success) return baseline;

    const d = parsed.data;
    const mergedCountries = Array.from(
      new Set([...baseline.countriesAllowed, ...d.countriesAllowed.map((c) => c.toUpperCase())])
    );
    const mergedExcluded = Array.from(
      new Set([...baseline.countriesExcluded, ...d.countriesExcluded.map((c) => c.toUpperCase())])
    );
    const mergedRegions = Array.from(
      new Set([...baseline.regionsAllowed, ...d.regionsAllowed.map((r) => r.toUpperCase())])
    );

    return {
      ...baseline,
      regionsAllowed: mergedRegions,
      countriesAllowed: mergedCountries,
      countriesExcluded: mergedExcluded,
      timezoneRange:
        d.timezoneRaw || d.timezoneMinOffset !== null
          ? {
              raw: d.timezoneRaw || baseline.timezoneRange.raw,
              minOffsetHours: d.timezoneMinOffset,
              maxOffsetHours: d.timezoneMaxOffset,
              explicitBand: d.timezoneMinOffset !== null,
            }
          : baseline.timezoneRange,
      relocationOrVisa:
        d.relocationOrVisa !== 'unknown' ? d.relocationOrVisa : baseline.relocationOrVisa,
      reasonPhrase: d.reasonPhrase || baseline.reasonPhrase,
      hasExplicitExclusion: mergedExcluded.includes('IN') || baseline.hasExplicitExclusion,
      confidence: 'medium',
    };
  } catch {
    return baseline;
  }
}

/**
 * Assign India-first Location Priority Tier (1..4) and preferred city ranking for one user.
 * Tier 1: India locations (preferred cities first) & Remote open to India
 * Tier 2: Worldwide / APAC remote / unrestricted remote
 * Tier 3: Other remote / EMEA / Timezone overlap mismatch / optional visa-sponsored foreign roles
 * Tier 4: Excluded by default ("US only", "EU only", "must reside in", "no visa sponsorship" when relocation needed)
 */
export function classifyJobLocationTier({ job = {}, eligibility = null, roleProfile = {} } = {}) {
  const elig = eligibility || extractJobEligibility(job);
  const preferredCountries = Array.isArray(roleProfile.preferredCountries) && roleProfile.preferredCountries.length > 0
    ? roleProfile.preferredCountries.map((c) => String(c || '').trim().toUpperCase()).filter(Boolean)
    : ['IN'];

  const rawCities =
    Array.isArray(roleProfile.preferredCities) && roleProfile.preferredCities.length > 0
      ? roleProfile.preferredCities
      : Array.isArray(roleProfile.locations)
        ? roleProfile.locations
        : [];
  const preferredCities = rawCities
    .map((c) => normalizeCityName(String(c || '').trim()).toLowerCase())
    .filter((c) => c && !['remote', 'india', 'worldwide', 'anywhere', 'hybrid'].includes(c));

  const acceptedOverlapHours = Number.isFinite(Number(roleProfile.acceptedTimezoneOverlapHours))
    ? Number(roleProfile.acceptedTimezoneOverlapHours)
    : 4;
  const showVisaRelocationJobs = Boolean(roleProfile.showVisaRelocationJobs);

  const countriesAllowed = (elig.countriesAllowed || []).map((c) => String(c).toUpperCase());
  const countriesExcluded = (elig.countriesExcluded || []).map((c) => String(c).toUpperCase());
  const regionsAllowed = (elig.regionsAllowed || []).map((r) => String(r).toUpperCase());

  const allowsIndia =
    countriesAllowed.includes('IN') ||
    preferredCountries.some((pc) => countriesAllowed.includes(pc));

  const isIndiaExplicitlyExcluded =
    countriesExcluded.includes('IN') ||
    Boolean(elig.hasExplicitExclusion && !allowsIndia && !regionsAllowed.includes('GLOBAL'));

  // Preferred city rank for sorting within Tier 1
  let preferredCityRank = 500;
  const jobLocBlob = `${elig.locationText || ''} ${job.location || ''}`.toLowerCase();
  const normalizedJobCities = (job.locations || [])
    .map((l) => normalizeCityName(typeof l === 'string' ? l : l?.city || '').toLowerCase())
    .filter(Boolean);

  if (preferredCities.length > 0 && allowsIndia) {
    for (let i = 0; i < preferredCities.length; i += 1) {
      const targetCity = preferredCities[i];
      if (
        normalizedJobCities.some((c) => c.includes(targetCity)) ||
        jobLocBlob.includes(targetCity)
      ) {
        preferredCityRank = i;
        break;
      }
    }
  }
  if (preferredCityRank === 500 && allowsIndia) {
    preferredCityRank = elig.isRemote && normalizedJobCities.length === 0 ? 150 : 100;
  }

  // Rule 1: Excluded (Tier 4)
  if (isIndiaExplicitlyExcluded) {
    return {
      locationTier: 4,
      tierLabel: 'Excluded',
      preferredCityRank: 500,
      eligibilityStatus: 'excluded',
      eligibilityReason: elig.reasonPhrase || 'Why: Restricted to another country',
      timezoneRequirement: elig.timezoneRange?.raw || '',
      eligibility: elig,
    };
  }

  // Non-India onsite/hybrid role requiring relocation or lacking visa sponsorship
  if (!allowsIndia && !elig.isRemote && countriesAllowed.length > 0) {
    if (elig.relocationOrVisa === 'not_sponsored' || !showVisaRelocationJobs) {
      return {
        locationTier: 4,
        tierLabel: 'Excluded',
        preferredCityRank: 500,
        eligibilityStatus: 'excluded',
        eligibilityReason:
          elig.relocationOrVisa === 'not_sponsored'
            ? elig.reasonPhrase || "Why: says 'No visa sponsorship'"
            : `Why: Onsite/Hybrid in ${countriesAllowed.join(', ')} (needs relocation/visa)`,
        timezoneRequirement: elig.timezoneRange?.raw || '',
        eligibility: elig,
      };
    }
    return {
      locationTier: 3,
      tierLabel: 'Tier 3 · International Relocation',
      preferredCityRank: 500,
      eligibilityStatus: 'eligible',
      eligibilityReason: `Relocation / visa (${countriesAllowed.join(', ')})`,
      timezoneRequirement: elig.timezoneRange?.raw || '',
      eligibility: elig,
    };
  }

  // Rule 2: Tier 1 — India location (city/hybrid/onsite) or Remote open to India
  if (allowsIndia) {
    const label =
      elig.isHybrid
        ? 'Tier 1 · India Hybrid'
        : elig.isRemote
          ? 'Tier 1 · India Remote'
          : 'Tier 1 · India';
    return {
      locationTier: 1,
      tierLabel: label,
      preferredCityRank,
      eligibilityStatus: 'eligible',
      eligibilityReason: elig.reasonPhrase || (elig.isRemote ? 'Remote open to India' : 'Located in India'),
      timezoneRequirement: elig.timezoneRange?.raw || '',
      eligibility: elig,
    };
  }

  // Rule 3: Timezone restriction / non-APAC regional restriction (Tier 3)
  const tz = elig.timezoneRange;
  const istInsideBand =
    tz &&
    tz.minOffsetHours !== null &&
    tz.maxOffsetHours !== null &&
    tz.minOffsetHours <= 5.5 &&
    tz.maxOffsetHours >= 5.5;

  if (tz && (tz.minOffsetHours !== null || tz.raw)) {
    const overlapHrs = computeIstOverlapHours(tz);
    const nonIndiaExplicitZone = !istInsideBand;
    if (
      (tz.explicitBand && nonIndiaExplicitZone) ||
      overlapHrs < acceptedOverlapHours ||
      regionsAllowed.includes('EMEA') ||
      regionsAllowed.includes('LATAM') ||
      regionsAllowed.includes('NAMER')
    ) {
      return {
        locationTier: 3,
        tierLabel: 'Tier 3 · Timezone Overlap',
        preferredCityRank: 500,
        eligibilityStatus: 'timezone_mismatch',
        eligibilityReason:
          elig.reasonPhrase || `Timezone overlap: ${tz.raw} (~${overlapHrs}h overlap with IST)`,
        timezoneRequirement: tz.raw || `${overlapHrs}h overlap with IST`,
        eligibility: elig,
      };
    }
  }

  if (
    (regionsAllowed.includes('EMEA') || regionsAllowed.includes('LATAM') || regionsAllowed.includes('NAMER')) &&
    !regionsAllowed.includes('GLOBAL') &&
    !regionsAllowed.includes('APAC')
  ) {
    const reg = regionsAllowed[0];
    return {
      locationTier: 3,
      tierLabel: `Tier 3 · ${reg} Hours`,
      preferredCityRank: 500,
      eligibilityStatus: 'timezone_mismatch',
      eligibilityReason: elig.reasonPhrase || `Region ${reg} (check IST overlap)`,
      timezoneRequirement: tz?.raw || `${reg} hours`,
      eligibility: elig,
    };
  }

  // Rule 4: Tier 2 — Worldwide, APAC, or unrestricted Remote
  if (regionsAllowed.includes('GLOBAL') || regionsAllowed.includes('APAC') || elig.isRemote) {
    const label = regionsAllowed.includes('APAC')
      ? 'Tier 2 · APAC Remote'
      : regionsAllowed.includes('GLOBAL')
        ? 'Tier 2 · Worldwide Remote'
        : 'Tier 2 · Unrestricted Remote';
    return {
      locationTier: 2,
      tierLabel: label,
      preferredCityRank: 500,
      eligibilityStatus: 'eligible',
      eligibilityReason:
        elig.reasonPhrase ||
        (regionsAllowed.includes('APAC')
          ? 'Open across APAC'
          : regionsAllowed.includes('GLOBAL')
            ? 'Remote open worldwide'
            : 'Remote with no country restriction stated'),
      timezoneRequirement: tz?.raw || '',
      eligibility: elig,
    };
  }

  // Fallback for truly ambiguous postings without remote or clear location
  return {
    locationTier: elig.relocationOrVisa === 'not_sponsored' && !showVisaRelocationJobs ? 4 : 3,
    tierLabel: elig.relocationOrVisa === 'not_sponsored' && !showVisaRelocationJobs ? 'Excluded' : 'Tier 3 · Unspecified Location',
    preferredCityRank: 500,
    eligibilityStatus: elig.relocationOrVisa === 'not_sponsored' && !showVisaRelocationJobs ? 'excluded' : 'timezone_mismatch',
    eligibilityReason: elig.reasonPhrase || 'Location ambiguous — verify before applying',
    timezoneRequirement: tz?.raw || '',
    eligibility: elig,
  };
}
