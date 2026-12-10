import crypto from 'node:crypto';
import zlib from 'node:zlib';
import { z } from 'zod';
import { Company } from '../../models/Company.js';
import { IngestError } from '../../models/IngestError.js';
import { JobVersion } from '../../models/JobVersion.js';
import {
  EMPLOYMENT_TYPES,
  PUBLIC_JOB_STATUSES,
  PublicJob,
  QUALITY_FLAG_CODES,
  REMOTE_TYPES,
  SENIORITY_LEVELS,
} from '../../models/PublicJob.js';
import { RawPayload } from '../../models/RawPayload.js';
import { analyzeJobQualityFlags } from '../jobQualityFlags.js';
import { canonicalizeJobUrl } from '../duplicateDetector.js';
import { extractJdKeywords } from '../resumeTailor.js';
import { logger } from '../../utils/logger.js';
import { extractJobEligibility } from '../discovery/locationEligibility.js';
import {
  detectWorkModeAndRelocation,
  normalizeIndianLocation,
  normalizeMultilingualTitle,
  parseIndianExperience,
  parseIndianSalary,
  parseIstRelativeDate,
  parseNoticePreference,
} from '../discovery/indiaNormalizer.js';
import { detectScamSignals } from '../discovery/scamDetector.js';
import {
  extractDomainFromUrl,
  normalizeTitleAndSeniority,
  stripHtmlTags,
} from '../discovery/normalizer.js';
import {
  normalizeCompanyNameKey,
  normalizeSkillsList,
  parseStructuredLocations,
} from './vocabularies.js';

export const MAX_DESCRIPTION_CHARS = 50_000;
export const BULK_BATCH_SIZE = 500;
export const MAX_JOB_VERSIONS_PER_JOB = 20;
export const MAX_RAW_PAYLOADS_PER_SOURCE = 3;

const ADAPTER_VERSION = '2.0.0';

export const rawJobIngestSchema = z.object({
  title: z.string().trim().min(1, 'title is required').max(300),
  company: z.string().trim().min(1, 'company is required').max(200),
  applyUrl: z.string().trim().max(2000).optional().default(''),
  link: z.string().trim().max(2000).optional().default(''),
  canonicalUrl: z.string().trim().max(2000).optional().default(''),
  source: z.string().trim().max(100).optional().default('manual'),
  platform: z.string().trim().max(100).optional(),
  sourceJobId: z.string().trim().max(200).optional().default(''),
  adapterVersion: z.string().trim().max(40).optional().default(ADAPTER_VERSION),
  confidence: z.union([z.number().min(0).max(1), z.enum(['high', 'medium', 'low'])]).optional().default(0.9),
  location: z.string().trim().max(400).optional().default(''),
  locations: z.array(z.any()).max(25).optional(),
  remoteType: z.string().trim().max(40).optional(),
  workplaceType: z.string().trim().max(40).optional(),
  salaryMin: z.union([z.null(), z.coerce.number().min(0)]).optional(),
  salaryMax: z.union([z.null(), z.coerce.number().min(0)]).optional(),
  salaryRangeText: z.string().trim().max(240).optional().default(''),
  currency: z.union([z.null(), z.string().trim().max(16)]).optional(),
  salaryPeriod: z.union([z.null(), z.string().trim().max(20)]).optional(),
  isEstimate: z.boolean().optional().default(false),
  employmentType: z.union([z.null(), z.string().trim().max(80)]).optional(),
  commitment: z.string().trim().max(80).optional(),
  seniority: z.union([z.null(), z.string().trim().max(60)]).optional(),
  experienceMin: z.union([z.null(), z.coerce.number().min(0).max(50)]).optional(),
  experienceMax: z.union([z.null(), z.coerce.number().min(0).max(60)]).optional(),
  skills: z.array(z.string()).max(100).optional(),
  descriptionText: z.string().max(150_000).optional(),
  description: z.string().max(150_000).optional(),
  descriptionHtml: z.string().max(250_000).optional(),
  postedAt: z.union([z.null(), z.string(), z.date()]).optional(),
  postedDate: z.union([z.null(), z.string(), z.date()]).optional(),
  validThrough: z.union([z.null(), z.string(), z.date()]).optional(),
  status: z.enum(['open', 'closed', 'unknown']).optional().default('open'),
  fresherFriendly: z.boolean().optional(),
  noticePreference: z.string().trim().max(120).optional(),
  indiaMeta: z.any().optional(),
  govtDetails: z.any().optional(),
  scam: z.any().optional(),
});

const CONFIDENCE_MAP = { high: 0.95, medium: 0.7, low: 0.45 };

export function normalizeConfidenceScore(val) {
  if (typeof val === 'number' && Number.isFinite(val)) {
    return Math.max(0, Math.min(1, Number(val)));
  }
  return CONFIDENCE_MAP[String(val || '').toLowerCase()] ?? 0.9;
}

export function getApplyUrlSourcePriority(sourceName = '', url = '') {
  const s = String(sourceName || '').toLowerCase().split(':')[0];
  if (s === 'career_page' || s === 'sitemap') return 100;
  if (
    [
      'greenhouse',
      'lever',
      'ashby',
      'workable',
      'smartrecruiters',
      'recruitee',
      'teamtailor',
      'personio',
    ].includes(s) ||
    /greenhouse\.io|lever\.co|ashbyhq\.com|workable\.com|smartrecruiters\.com|recruitee\.com|personio\.|teamtailor\./i.test(
      url
    )
  ) {
    return 90;
  }
  if (/https?:\/\//i.test(url)) return 60;
  return 20;
}

function parseUtcDateOrNull(val) {
  if (!val) return null;
  const d = val instanceof Date ? val : new Date(val);
  if (Number.isNaN(d.getTime())) return null;
  return new Date(d.toISOString());
}

function normalizeEmploymentEnum(rawEmp = '', rawCommitment = '', title = '') {
  const blob = `${rawEmp || ''} ${rawCommitment || ''} ${title}`.toLowerCase();
  let mapped = 'unknown';
  if (/\b(intern(?:ship)?|trainee|apprentice|co-?op)\b/i.test(blob)) mapped = 'internship';
  else if (/\b(contract|freelance|consultant)\b/i.test(blob)) mapped = 'contract';
  else if (/\b(temp(?:orary)?)\b/i.test(blob)) mapped = 'temporary';
  else if (/\b(part[\s-]?time)\b/i.test(blob)) mapped = 'part_time';
  else if (/\b(full[\s-]?time|permanent)\b/i.test(blob)) mapped = 'full_time';
  return EMPLOYMENT_TYPES.includes(mapped) ? mapped : 'unknown';
}

function normalizeRemoteEnum(rawRemote = '', workplaceType = '', locations = [], title = '') {
  const blob = `${rawRemote || ''} ${workplaceType || ''} ${title}`.toLowerCase();
  if (blob.includes('hybrid')) return 'hybrid';
  if (/\b(remote|telecommute|work from home|wfh|anywhere)\b/i.test(blob)) return 'remote';
  if (/\b(on-?site|onsite|in-?office|wfo|in-?person)\b/i.test(blob)) return 'onsite';
  if (locations.some((l) => l.remote) && locations.every((l) => l.remote || !l.city)) return 'remote';
  if (locations.length > 0 && locations.some((l) => l.city)) return 'onsite';
  return REMOTE_TYPES.includes(rawRemote) ? rawRemote : 'unknown';
}

export function computeJobFingerprint({ company = '', normalizedTitle = '', locations = [], remoteType = 'unknown' }) {
  const compKey = normalizeCompanyNameKey(company) || String(company).trim().toLowerCase();
  const titleKey = String(normalizedTitle || '').trim().toLowerCase();
  const loc = Array.isArray(locations) && locations[0]
    ? [locations[0].city, locations[0].country].filter(Boolean).join(',').toLowerCase()
    : remoteType === 'remote'
      ? 'remote'
      : '';
  return crypto.createHash('sha256').update(`${compKey}|${titleKey}|${loc}`).digest('hex');
}

export function computeMeaningfulJobHash({
  title,
  salary,
  locations,
  remoteType,
  employmentType,
  seniority,
  status,
  descriptionText,
}) {
  return crypto
    .createHash('sha256')
    .update(
      JSON.stringify({
        title,
        salary: {
          min: salary?.min ?? null,
          max: salary?.max ?? null,
          currency: salary?.currency ?? null,
          period: salary?.period ?? null,
        },
        locations: (locations || []).map((l) => ({
          city: l.city || '',
          state: l.state || '',
          country: l.country || '',
          remote: Boolean(l.remote),
        })),
        remoteType,
        employmentType,
        seniority,
        status,
        descriptionText,
      })
    )
    .digest('hex');
}

function mapQualityFlags(rawDesc = '', postedAt = null, salaryText = '', confidence = 0.9, locations = []) {
  const analyzed = analyzeJobQualityFlags({
    description: rawDesc,
    postedDate: postedAt,
    salaryRangeText: salaryText,
  });

  const codeMap = {
    NO_SALARY_RANGE: 'missing_salary',
    VAGUE_JD: 'vague_jd',
    BUZZWORD_HEAVY: 'buzzword_heavy',
    STALE_REPOST: 'stale_repost',
    HIGH_EXP_GAP: 'high_experience_gap',
  };

  const flags = [];
  for (const item of analyzed || []) {
    const mapped = codeMap[item.code] || (QUALITY_FLAG_CODES.includes(item.code) ? item.code : null);
    if (mapped && !flags.includes(mapped)) flags.push(mapped);
  }
  if (!salaryText && !flags.includes('missing_salary')) flags.push('missing_salary');
  if (confidence < 0.6 && !flags.includes('low_confidence_extraction')) {
    flags.push('low_confidence_extraction');
  }
  if (!locations || locations.length === 0) flags.push('missing_location');

  let ghostRisk = 0;
  if (flags.includes('vague_jd')) ghostRisk += 0.25;
  if (flags.includes('stale_repost')) ghostRisk += 0.35;
  if (flags.includes('missing_salary')) ghostRisk += 0.1;
  if (flags.includes('low_confidence_extraction')) ghostRisk += 0.2;
  ghostRisk = Math.min(1, Number(ghostRisk.toFixed(2)));

  return { flags, ghostRisk };
}

export function normalizeRawJobForPublicStorage(validatedRaw, { now = new Date() } = {}) {
  const title = String(validatedRaw.title || '').replace(/\s+/g, ' ').trim();
  const company = String(validatedRaw.company || '').replace(/\s+/g, ' ').trim();
  const applyUrl = String(validatedRaw.applyUrl || validatedRaw.link || '').trim();
  const rawCanon = canonicalizeJobUrl(validatedRaw.canonicalUrl || applyUrl);
  const canonicalUrl = /^https?:\/\//i.test(rawCanon) ? rawCanon.slice(0, 2000) : undefined;

  const { normalizedTitle, seniority: parsedSeniority } = normalizeTitleAndSeniority(
    normalizeMultilingualTitle(title).englishTitle || title
  );
  const multilingual = normalizeMultilingualTitle(title);
  const rawSen = String(validatedRaw.seniority || parsedSeniority || 'unknown').toLowerCase();
  const seniority = SENIORITY_LEVELS.includes(rawSen) ? rawSen : 'unknown';

  const descriptionPlain = stripHtmlTags(
    validatedRaw.descriptionText || validatedRaw.description || validatedRaw.descriptionHtml || ''
  )
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, MAX_DESCRIPTION_CHARS);

  const remotePreliminary = normalizeRemoteEnum(
    validatedRaw.remoteType,
    validatedRaw.workplaceType,
    [],
    title
  );
  const locations = parseStructuredLocations(
    validatedRaw.locations,
    validatedRaw.location,
    remotePreliminary
  );
  const modeInfo = detectWorkModeAndRelocation(
    `${title} ${validatedRaw.location || ''} ${descriptionPlain.slice(0, 600)}`,
    normalizeRemoteEnum(
      validatedRaw.remoteType,
      validatedRaw.workplaceType,
      locations,
      title
    )
  );
  const remoteType = modeInfo.remoteType;
  const indiaLocInfo = normalizeIndianLocation(validatedRaw.location || '', descriptionPlain);

  const salaryDetails = parseIndianSalary({
    salaryText: validatedRaw.salaryRangeText,
    salaryMin: validatedRaw.salaryMin,
    salaryMax: validatedRaw.salaryMax,
    currency: validatedRaw.currency,
    salaryPeriod: validatedRaw.salaryPeriod,
  });
  const salaryRawText =
    validatedRaw.salaryRangeText && !/^(?:n\/?a|none|null|-)$/i.test(validatedRaw.salaryRangeText.trim())
      ? validatedRaw.salaryRangeText.trim().slice(0, 240)
      : '';
  const salary = {
    min: salaryDetails.salaryMin,
    max: salaryDetails.salaryMax,
    currency: salaryDetails.currency || null,
    period: salaryDetails.salaryPeriod || null,
    isEstimate: Boolean(validatedRaw.isEstimate),
    rawText: salaryRawText,
  };

  const expParsed = parseIndianExperience(`${title}\n${descriptionPlain}`);
  const minYears = validatedRaw.experienceMin ?? expParsed.experienceMin ?? null;
  const maxYears = validatedRaw.experienceMax ?? expParsed.experienceMax ?? null;
  const experience = {
    minYears: minYears !== null && Number.isFinite(Number(minYears)) ? Math.min(50, Math.max(0, Number(minYears))) : null,
    maxYears:
      maxYears !== null && Number.isFinite(Number(maxYears))
        ? Math.min(60, Math.max(minYears ?? 0, Number(maxYears)))
        : null,
  };

  const extractedKw = extractJdKeywords(`${multilingual.englishTitle || title}\n${descriptionPlain}`, 25);
  const skills = normalizeSkillsList([...(validatedRaw.skills || []), ...extractedKw]).slice(0, 35);

  const postedAt = parseIstRelativeDate(validatedRaw.postedAt || validatedRaw.postedDate, now);
  const validThrough = parseIstRelativeDate(validatedRaw.validThrough, now);
  const noticePreference =
    validatedRaw.noticePreference ||
    validatedRaw.indiaMeta?.noticePreference ||
    parseNoticePreference(descriptionPlain);
  const fresherFriendly = Boolean(
    validatedRaw.fresherFriendly ?? validatedRaw.indiaMeta?.fresherFriendly ?? expParsed.fresherFriendly
  );
  const indiaMeta = {
    panIndia: Boolean(validatedRaw.indiaMeta?.panIndia ?? indiaLocInfo.panIndia),
    multipleLocations: Boolean(validatedRaw.indiaMeta?.multipleLocations ?? indiaLocInfo.multipleLocations),
    fresherFriendly,
    noticePreference: String(noticePreference || '').slice(0, 120),
    relocationRequired: Boolean(
      validatedRaw.indiaMeta?.relocationRequired ?? modeInfo.relocationRequired
    ),
    originalTitle: multilingual.containsIndicScript
      ? multilingual.originalTitle.slice(0, 240)
      : String(validatedRaw.indiaMeta?.originalTitle || '').slice(0, 240),
    states: Array.from(
      new Set([
        ...(Array.isArray(validatedRaw.indiaMeta?.states) ? validatedRaw.indiaMeta.states : []),
        ...locations.map((l) => l.state).filter(Boolean),
        ...indiaLocInfo.states,
      ])
    ).slice(0, 15),
  };

  const scamDetected = detectScamSignals({
    title,
    company,
    applyUrl,
    salaryRangeText: salaryRawText,
    salaryMin: salary.min,
    salaryMax: salary.max,
    currency: salary.currency,
    salaryPeriod: salary.period,
    descriptionText: descriptionPlain,
  });
  const scam = {
    isFlagged: Boolean(validatedRaw.scam?.isFlagged ?? scamDetected.isFlagged),
    riskScore: Math.max(Number(validatedRaw.scam?.riskScore || 0), scamDetected.riskScore),
    reasons: Array.from(
      new Set([...(Array.isArray(validatedRaw.scam?.reasons) ? validatedRaw.scam.reasons : []), ...scamDetected.reasons])
    ),
    reportedCount: Number(validatedRaw.scam?.reportedCount || 0),
  };

  const govtDetails = validatedRaw.govtDetails?.isGovernment
    ? {
        isGovernment: true,
        organization: String(validatedRaw.govtDetails.organization || company || '').slice(0, 180),
        postName: String(validatedRaw.govtDetails.postName || title || '').slice(0, 240),
        vacancies: String(validatedRaw.govtDetails.vacancies || '').slice(0, 80),
        qualification: String(validatedRaw.govtDetails.qualification || '').slice(0, 300),
        ageLimit: String(validatedRaw.govtDetails.ageLimit || '').slice(0, 120),
        applicationStartDate: parseIstRelativeDate(validatedRaw.govtDetails.applicationStartDate, now),
        lastDate: parseIstRelativeDate(validatedRaw.govtDetails.lastDate, now),
        fee: String(validatedRaw.govtDetails.fee || '').slice(0, 160),
        officialNotificationUrl: String(
          validatedRaw.govtDetails.officialNotificationUrl || applyUrl || ''
        ).slice(0, 1000),
        officialApplyUrl: String(validatedRaw.govtDetails.officialApplyUrl || applyUrl || '').slice(
          0,
          1000
        ),
      }
    : {
        isGovernment: false,
        organization: '',
        postName: '',
        vacancies: '',
        qualification: '',
        ageLimit: '',
        applicationStartDate: null,
        lastDate: null,
        fee: '',
        officialNotificationUrl: '',
        officialApplyUrl: '',
      };
  const employmentType = normalizeEmploymentEnum(
    validatedRaw.employmentType,
    validatedRaw.commitment,
    title
  );
  const confidence = normalizeConfidenceScore(validatedRaw.confidence);
  const sourceName = String(validatedRaw.source || validatedRaw.platform || 'manual').trim();
  const sourceEntry = {
    name: sourceName,
    sourceJobId: String(validatedRaw.sourceJobId || ''),
    url: applyUrl || canonicalUrl || '',
    firstSeenAt: now,
    lastSeenAt: now,
    confidence,
    adapterVersion: validatedRaw.adapterVersion || ADAPTER_VERSION,
  };

  const salaryPresent = salary.min !== null || salary.max !== null;
  const completenessChecks = [
    Boolean(title),
    Boolean(company),
    locations.length > 0 || remoteType === 'remote',
    descriptionPlain.length >= 40,
    Boolean(applyUrl),
    Boolean(postedAt),
    salaryPresent,
    skills.length > 0,
  ];
  const completeness = Number(
    (completenessChecks.filter(Boolean).length / completenessChecks.length).toFixed(2)
  );
  const qualityMeta = mapQualityFlags(
    descriptionPlain,
    postedAt,
    salaryRawText || (salaryPresent ? `${salary.currency || ''} ${salary.min}` : ''),
    confidence,
    locations
  );

  const status = PUBLIC_JOB_STATUSES.includes(validatedRaw.status) ? validatedRaw.status : 'open';
  const fingerprint = computeJobFingerprint({ company, normalizedTitle, locations, remoteType });
  const eligRaw = extractJobEligibility({
    title,
    location: validatedRaw.location || '',
    locations,
    remoteType,
    workplaceType: validatedRaw.workplaceType || '',
    descriptionText: descriptionPlain,
  });
  const eligibility = {
    regionsAllowed: eligRaw.regionsAllowed,
    countriesAllowed: eligRaw.countriesAllowed,
    countriesExcluded: eligRaw.countriesExcluded,
    timezoneRange: eligRaw.timezoneRange,
    relocationOrVisa: eligRaw.relocationOrVisa,
    confidence: eligRaw.confidence,
    reasonPhrase: eligRaw.reasonPhrase,
  };
  const descriptionHash = computeMeaningfulJobHash({
    title,
    salary,
    locations,
    remoteType,
    employmentType,
    seniority,
    status,
    descriptionText: descriptionPlain,
  });

  return {
    fingerprint,
    canonicalUrl,
    applyUrl: applyUrl || canonicalUrl || '',
    title,
    normalizedTitle,
    company,
    companyDomain: extractDomainFromUrl(applyUrl || canonicalUrl || ''),
    locations,
    remoteType,
    salary,
    employmentType,
    seniority,
    experience,
    skills,
    descriptionText: descriptionPlain,
    descriptionHash,
    postedAt,
    validThrough,
    firstSeenAt: now,
    lastSeenAt: now,
    closedAt: status === 'closed' ? now : null,
    missedRunCount: 0,
    status,
    sourceEntry,
    confidence,
    quality: {
      flags: qualityMeta.flags,
      ghostRisk: qualityMeta.ghostRisk,
      completeness,
    },
    eligibility,
    indiaMeta,
    govtDetails,
    scam,
    schemaVersion: 1,
  };
}

function maxConfidence(sources = []) {
  if (!Array.isArray(sources) || sources.length === 0) return 0;
  return Math.max(...sources.map((s) => Number(s.confidence || 0)));
}

function chooseMergedField(existingVal, incomingVal, existingConf, incomingConf) {
  const hasExisting =
    existingVal !== undefined &&
    existingVal !== null &&
    existingVal !== '' &&
    existingVal !== 'unknown' &&
    (!Array.isArray(existingVal) || existingVal.length > 0);
  const hasIncoming =
    incomingVal !== undefined &&
    incomingVal !== null &&
    incomingVal !== '' &&
    incomingVal !== 'unknown' &&
    (!Array.isArray(incomingVal) || incomingVal.length > 0);

  if (!hasIncoming) return existingVal;
  if (!hasExisting) return incomingVal;
  return incomingConf > existingConf + 0.05 ? incomingVal : existingVal;
}

function buildMergedDocumentState(existingDoc, incoming, now) {
  const existingConf = maxConfidence(existingDoc.sources);
  const incomingConf = incoming.confidence;

  const title = chooseMergedField(existingDoc.title, incoming.title, existingConf, incomingConf);
  const normalizedTitle =
    title === incoming.title ? incoming.normalizedTitle : existingDoc.normalizedTitle;
  const locations =
    Array.isArray(existingDoc.locations) && existingDoc.locations.length > 0
      ? incoming.locations.length > 0 && incomingConf > existingConf + 0.05
        ? incoming.locations
        : existingDoc.locations
      : incoming.locations;
  const remoteType = chooseMergedField(
    existingDoc.remoteType,
    incoming.remoteType,
    existingConf,
    incomingConf
  );
  const employmentType = chooseMergedField(
    existingDoc.employmentType,
    incoming.employmentType,
    existingConf,
    incomingConf
  );
  const seniority = chooseMergedField(
    existingDoc.seniority,
    incoming.seniority,
    existingConf,
    incomingConf
  );

  const existingHasSalary =
    existingDoc.salary && (existingDoc.salary.min !== null || existingDoc.salary.max !== null);
  const incomingHasSalary =
    incoming.salary && (incoming.salary.min !== null || incoming.salary.max !== null);
  const salary = !existingHasSalary && incomingHasSalary
    ? incoming.salary
    : existingHasSalary && incomingHasSalary && incomingConf >= existingConf
      ? incoming.salary
      : existingDoc.salary || incoming.salary;

  const experience = {
    minYears: chooseMergedField(
      existingDoc.experience?.minYears ?? null,
      incoming.experience?.minYears ?? null,
      existingConf,
      incomingConf
    ),
    maxYears: chooseMergedField(
      existingDoc.experience?.maxYears ?? null,
      incoming.experience?.maxYears ?? null,
      existingConf,
      incomingConf
    ),
  };

  const descriptionText =
    incoming.descriptionText &&
    (!existingDoc.descriptionText ||
      (incoming.descriptionText.length >= existingDoc.descriptionText.length * 0.8 &&
        incoming.descriptionText !== existingDoc.descriptionText))
      ? incoming.descriptionText
      : existingDoc.descriptionText || incoming.descriptionText;

  const skills = normalizeSkillsList([...(existingDoc.skills || []), ...(incoming.skills || [])]).slice(
    0,
    35
  );
  const postedAt = existingDoc.postedAt || incoming.postedAt || null;
  const validThrough = incoming.validThrough || existingDoc.validThrough || null;
  const status = incoming.status === 'closed' ? 'closed' : 'open';

  let applyUrl = existingDoc.applyUrl || incoming.applyUrl || '';
  if (incoming.applyUrl) {
    const existingPrimary = existingDoc.sources?.[0]?.name || '';
    const pExisting = getApplyUrlSourcePriority(existingPrimary, existingDoc.applyUrl || '');
    const pIncoming = getApplyUrlSourcePriority(incoming.sourceEntry.name, incoming.applyUrl);
    if (!existingDoc.applyUrl || pIncoming > pExisting) {
      applyUrl = incoming.applyUrl;
    }
  }

  const nextSources = Array.isArray(existingDoc.sources) ? [...existingDoc.sources] : [];
  const srcIdx = nextSources.findIndex(
    (s) =>
      s.name === incoming.sourceEntry.name &&
      (s.sourceJobId === incoming.sourceEntry.sourceJobId || !s.sourceJobId)
  );
  if (srcIdx >= 0) {
    nextSources[srcIdx] = {
      ...nextSources[srcIdx],
      url: incoming.sourceEntry.url || nextSources[srcIdx].url,
      lastSeenAt: now,
      confidence: Math.max(Number(nextSources[srcIdx].confidence || 0), incoming.confidence),
      adapterVersion: incoming.sourceEntry.adapterVersion,
    };
  } else {
    nextSources.push(incoming.sourceEntry);
  }

  const nextHash = computeMeaningfulJobHash({
    title,
    salary,
    locations,
    remoteType,
    employmentType,
    seniority,
    status,
    descriptionText,
  });

  const changes = [];
  if (existingDoc.title !== title) {
    changes.push({ field: 'title', oldValue: existingDoc.title, newValue: title });
  }
  const prevMin = existingDoc.salary?.min ?? null;
  const prevMax = existingDoc.salary?.max ?? null;
  if (prevMin !== (salary?.min ?? null) || prevMax !== (salary?.max ?? null)) {
    changes.push({
      field: 'salary',
      oldValue: prevMin !== null || prevMax !== null ? `${prevMin}-${prevMax} ${existingDoc.salary?.currency || ''}`.trim() : null,
      newValue: salary?.min !== null || salary?.max !== null ? `${salary.min}-${salary.max} ${salary?.currency || ''}`.trim() : null,
    });
  }
  if (JSON.stringify(existingDoc.locations || []) !== JSON.stringify(locations || [])) {
    changes.push({
      field: 'locations',
      oldValue: (existingDoc.locations || []).map((l) => l.city || l.country).join(', '),
      newValue: (locations || []).map((l) => l.city || l.country).join(', '),
    });
  }
  if (existingDoc.status !== status) {
    changes.push({ field: 'status', oldValue: existingDoc.status, newValue: status });
  }
  const descriptionChanged =
    Boolean(descriptionText) &&
    Boolean(existingDoc.descriptionText) &&
    existingDoc.descriptionText !== descriptionText;
  if (descriptionChanged) {
    changes.push({
      field: 'descriptionHash',
      oldValue: existingDoc.descriptionHash,
      newValue: nextHash,
    });
  }

  return {
    nextHash,
    hasMeaningfulChange: changes.length > 0 && nextHash !== existingDoc.descriptionHash,
    changes,
    descriptionChanged,
    sourceAdded: srcIdx < 0,
    setFields: {
      applyUrl,
      title,
      normalizedTitle,
      locations,
      remoteType,
      salary,
      employmentType,
      seniority,
      experience,
      skills,
      descriptionText,
      descriptionHash: nextHash,
      postedAt,
      validThrough,
      status,
      closedAt: status === 'closed' ? existingDoc.closedAt || now : null,
      missedRunCount: 0,
      sources: nextSources,
      quality: incoming.quality,
      eligibility: incoming.eligibility,
      indiaMeta: incoming.indiaMeta,
      govtDetails: existingDoc.govtDetails?.isGovernment ? existingDoc.govtDetails : incoming.govtDetails,
      scam: existingDoc.scam?.reportedCount ? { ...incoming.scam, reportedCount: existingDoc.scam.reportedCount, isFlagged: existingDoc.scam.isFlagged || incoming.scam?.isFlagged } : incoming.scam,
      schemaVersion: 1,
    },
  };
}

async function resolveCompanyMap(normalizedJobs) {
  const companyMap = new Map();
  const uniqueNames = new Map();
  for (const j of normalizedJobs) {
    const key = normalizeCompanyNameKey(j.company) || j.company.toLowerCase();
    if (!uniqueNames.has(key)) {
      uniqueNames.set(key, {
        normalizedName: key,
        name: j.company,
        domain: j.companyDomain || '',
      });
    }
  }
  if (uniqueNames.size === 0) return companyMap;

  const existing = await Company.find({ normalizedName: { $in: Array.from(uniqueNames.keys()) } })
    .select('_id normalizedName')
    .lean();
  for (const c of existing) companyMap.set(c.normalizedName, c._id);

  const missingOps = [];
  for (const [norm, info] of uniqueNames.entries()) {
    if (!companyMap.has(norm)) {
      missingOps.push({
        updateOne: {
          filter: { normalizedName: norm },
          update: {
            $setOnInsert: {
              name: info.name,
              normalizedName: norm,
              domain: info.domain,
              atsType: 'unknown',
              discoveredBy: 'manual',
              isActive: true,
              schemaVersion: 1,
            },
          },
          upsert: true,
        },
      });
    }
  }
  if (missingOps.length > 0) {
    await Company.bulkWrite(missingOps, { ordered: false }).catch(() => {});
    const refreshed = await Company.find({ normalizedName: { $in: Array.from(uniqueNames.keys()) } })
      .select('_id normalizedName')
      .lean();
    for (const c of refreshed) companyMap.set(c.normalizedName, c._id);
  }
  return companyMap;
}

async function appendJobVersionsWithCap(versionPayloads = []) {
  if (versionPayloads.length === 0) return;
  await JobVersion.insertMany(versionPayloads, { ordered: false }).catch(() => {});

  const jobIds = Array.from(new Set(versionPayloads.map((v) => String(v.jobId))));
  for (const jid of jobIds) {
    const count = await JobVersion.countDocuments({ jobId: jid });
    if (count > MAX_JOB_VERSIONS_PER_JOB) {
      const oldest = await JobVersion.find({ jobId: jid })
        .sort({ changedAt: 1 })
        .limit(count - MAX_JOB_VERSIONS_PER_JOB)
        .select('_id')
        .lean();
      if (oldest.length > 0) {
        await JobVersion.deleteMany({ _id: { $in: oldest.map((o) => o._id) } });
      }
    }
  }
}

async function logIngestErrors(errors = []) {
  if (errors.length === 0) return;
  await IngestError.insertMany(errors, { ordered: false }).catch(() => {});
}

/**
 * Record compressed raw API response payload (opt-in per source, max 3 recent kept per source).
 */
export async function recordRawPayloadIfEnabled({ sourceDoc, rawText, now = new Date() }) {
  if (!sourceDoc?.captureRawPayloads || !rawText) return null;
  const compressedPayload = zlib.gzipSync(Buffer.from(String(rawText), 'utf8'));
  const contentHash = crypto.createHash('sha256').update(String(rawText)).digest('hex');

  const doc = await RawPayload.create({
    sourceId: sourceDoc._id,
    sourceName: sourceDoc.name || sourceDoc.platform,
    platform: sourceDoc.platform,
    compressedPayload,
    contentHash,
    byteSize: compressedPayload.length,
    createdAt: now,
    schemaVersion: 1,
  });

  const existing = await RawPayload.find({ sourceId: sourceDoc._id })
    .sort({ createdAt: -1 })
    .skip(MAX_RAW_PAYLOADS_PER_SOURCE)
    .select('_id')
    .lean();
  if (existing.length > 0) {
    await RawPayload.deleteMany({ _id: { $in: existing.map((d) => d._id) } }).catch(() => {});
  }
  return doc;
}

/**
 * Single centralized ingestion entry point for `jobs` (`PublicJob`).
 * Validates with Zod, normalizes, deduplicates via fingerprint/canonicalUrl, merges without losing data,
 * records `job_versions` only on meaningful diffs (capped at 20), and writes in 500-doc `bulkWrite` batches.
 */
export async function saveJobsBatch(
  rawJobs = [],
  {
    sourceName = '',
    sourceId = null,
    now = new Date(),
    companyIdOverride = null,
    resolveCompanies = true,
    returnDocs = undefined,
  } = {}
) {
  const validNormalized = [];
  const ingestErrors = [];
  const byBatchFingerprint = new Map();

  for (const raw of Array.isArray(rawJobs) ? rawJobs : []) {
    const effectiveSource =
      sourceName && (!raw?.source || sourceName.startsWith(`${raw.source}:`))
        ? sourceName
        : raw?.source || sourceName || raw?.platform || 'manual';

    const parsed = rawJobIngestSchema.safeParse({
      ...raw,
      source: effectiveSource,
    });

    if (!parsed.success) {
      const payloadHash = crypto
        .createHash('sha256')
        .update(JSON.stringify(raw || {}))
        .digest('hex');
      ingestErrors.push({
        source: String(effectiveSource || 'unknown'),
        sourceId: sourceId || null,
        reason: parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; '),
        errorCode: 'ZOD_VALIDATION_ERROR',
        payloadHash,
        createdAt: now,
        schemaVersion: 1,
      });
      continue;
    }

    const norm = normalizeRawJobForPublicStorage(parsed.data, { now });
    const prevInBatch = byBatchFingerprint.get(norm.fingerprint);
    if (prevInBatch) {
      const mergedInBatch = buildMergedDocumentState(
        { ...prevInBatch, sources: [prevInBatch.sourceEntry] },
        norm,
        now
      );
      Object.assign(prevInBatch, mergedInBatch.setFields);
      prevInBatch.sourceEntry = mergedInBatch.setFields.sources[0];
      prevInBatch._extraSources = mergedInBatch.setFields.sources;
      continue;
    }
    byBatchFingerprint.set(norm.fingerprint, norm);
    validNormalized.push(norm);
  }

  if (ingestErrors.length > 0) {
    await logIngestErrors(ingestErrors);
  }

  if (validNormalized.length === 0) {
    return {
      jobs: [],
      created: 0,
      updated: 0,
      unchanged: 0,
      errors: ingestErrors.length,
    };
  }

  const companyMap =
    resolveCompanies && !companyIdOverride
      ? await resolveCompanyMap(validNormalized).catch(() => new Map())
      : new Map();

  const fingerprints = validNormalized.map((j) => j.fingerprint);
  const canonicalUrls = validNormalized.map((j) => j.canonicalUrl).filter(Boolean);

  const byFingerprint = new Map();
  const byCanonicalUrl = new Map();
  for (let i = 0; i < validNormalized.length; i += BULK_BATCH_SIZE) {
    const slice = validNormalized.slice(i, i + BULK_BATCH_SIZE);
    const sliceFps = slice.map((j) => j.fingerprint);
    const sliceUrls = slice.map((j) => j.canonicalUrl).filter(Boolean);
    const existingSlice = await PublicJob.find({
      $or: [
        { fingerprint: { $in: sliceFps } },
        ...(sliceUrls.length > 0 ? [{ canonicalUrl: { $in: sliceUrls } }] : []),
      ],
    }).lean();
    for (const d of existingSlice) {
      byFingerprint.set(d.fingerprint, d);
      if (d.canonicalUrl) byCanonicalUrl.set(d.canonicalUrl, d);
    }
  }

  const bulkOps = [];
  const versionPayloads = [];
  const retryQueue = [];
  let createdCount = 0;
  let updatedCount = 0;
  let unchangedCount = 0;

  for (const item of validNormalized) {
    const companyKey = normalizeCompanyNameKey(item.company) || item.company.toLowerCase();
    const resolvedCompanyId = companyIdOverride || companyMap.get(companyKey) || null;
    const existing =
      byFingerprint.get(item.fingerprint) ||
      (item.canonicalUrl ? byCanonicalUrl.get(item.canonicalUrl) : null);

    if (!existing) {
      createdCount += 1;
      bulkOps.push({
        updateOne: {
          filter: { fingerprint: item.fingerprint },
          update: {
            $setOnInsert: {
              fingerprint: item.fingerprint,
              ...(item.canonicalUrl ? { canonicalUrl: item.canonicalUrl } : {}),
              applyUrl: item.applyUrl,
              title: item.title,
              normalizedTitle: item.normalizedTitle,
              company: item.company,
              companyId: resolvedCompanyId,
              companyDomain: item.companyDomain,
              locations: item.locations,
              remoteType: item.remoteType,
              salary: item.salary,
              employmentType: item.employmentType,
              seniority: item.seniority,
              experience: item.experience,
              skills: item.skills,
              descriptionText: item.descriptionText,
              descriptionHash: item.descriptionHash,
              postedAt: item.postedAt,
              validThrough: item.validThrough,
              firstSeenAt: item.firstSeenAt,
              status: item.status,
              closedAt: item.closedAt,
              missedRunCount: 0,
              sources: item._extraSources || [item.sourceEntry],
              quality: item.quality,
              eligibility: item.eligibility,
              indiaMeta: item.indiaMeta,
              govtDetails: item.govtDetails,
              scam: item.scam,
              schemaVersion: 1,
            },
            $max: { lastSeenAt: now },
          },
          upsert: true,
        },
        _metaItem: item,
      });
      continue;
    }

    const merged = buildMergedDocumentState(existing, item, now);

    if (!merged.hasMeaningfulChange && !merged.sourceAdded) {
      unchangedCount += 1;
      // Idempotent path: content hash unchanged and source present — only bump lastSeenAt
      const needsReset = existing.status === 'unknown' || (existing.missedRunCount || 0) > 0;
      bulkOps.push({
        updateOne: {
          filter: { _id: existing._id },
          update: {
            ...(needsReset ? { $set: { missedRunCount: 0, status: 'open' } } : {}),
            $max: { lastSeenAt: now },
          },
        },
        _metaItem: item,
      });
      continue;
    }

    updatedCount += 1;
    bulkOps.push({
      updateOne: {
        filter: { _id: existing._id },
        update: {
          $set: merged.setFields,
          $max: { lastSeenAt: now },
        },
      },
      _metaItem: item,
    });

    if (merged.hasMeaningfulChange) {
      versionPayloads.push({
        jobId: existing._id,
        changedAt: now,
        changes: merged.changes,
        ...(merged.descriptionChanged ? { descriptionText: merged.setFields.descriptionText } : {}),
        schemaVersion: 1,
      });
    }
  }

  const bulkWriteErrors = [];
  let driverInserted = 0;
  let driverModified = 0;
  let hasDriverCounts = false;

  for (let i = 0; i < bulkOps.length; i += BULK_BATCH_SIZE) {
    const batch = bulkOps.slice(i, i + BULK_BATCH_SIZE);
    const driverOps = batch.map(({ updateOne }) => ({ updateOne }));
    try {
      const bulkRes = await PublicJob.bulkWrite(driverOps, { ordered: false });
      if (
        bulkRes &&
        (bulkRes.upsertedCount !== undefined ||
          bulkRes.insertedCount !== undefined ||
          bulkRes.modifiedCount !== undefined)
      ) {
        hasDriverCounts = true;
        driverInserted += (bulkRes.upsertedCount || 0) + (bulkRes.insertedCount || 0);
        driverModified += bulkRes.modifiedCount || 0;
      }
    } catch (err) {
      const writeErrors = err?.writeErrors || [];
      const nonDupErrors = writeErrors.filter((w) => w.code !== 11000 && w.err?.code !== 11000);
      const dupErrors = writeErrors.filter((w) => w.code === 11000 || w.err?.code === 11000);

      for (const we of dupErrors) {
        const failedIdx = we.index;
        const metaItem = batch[failedIdx]?._metaItem;
        if (metaItem) retryQueue.push(metaItem);
      }
      if (err?.code === 11000 && writeErrors.length === 0) {
        batch.forEach((b) => retryQueue.push(b._metaItem));
      }

      for (const we of nonDupErrors) {
        const msg = we?.errmsg || we?.err?.errmsg || we?.message || 'Unknown bulkWrite error';
        bulkWriteErrors.push({ index: we.index, code: we.code || we.err?.code || 'WRITE_ERROR', message: msg });
        logger.error({ event: 'public_job_bulk_write_error', source: sourceName, code: we.code, message: msg });
      }
      if (!err?.code && nonDupErrors.length === 0 && dupErrors.length === 0) {
        logger.error({ event: 'public_job_bulk_write_fatal', source: sourceName, message: err?.message });
        throw err;
      }
    }
  }

  if (bulkWriteErrors.length > 0) {
    await logIngestErrors(
      bulkWriteErrors.map((e) => ({
        source: String(sourceName || 'unknown'),
        sourceId: sourceId || null,
        reason: e.message,
        errorCode: String(e.code || 'BULK_WRITE_ERROR'),
        payloadHash: crypto.createHash('sha256').update(JSON.stringify(e)).digest('hex'),
        createdAt: now,
        schemaVersion: 1,
      }))
    );
  }

  for (const item of retryQueue) {
    const existing = await PublicJob.findOne({
      $or: [
        { fingerprint: item.fingerprint },
        ...(item.canonicalUrl ? [{ canonicalUrl: item.canonicalUrl }] : []),
      ],
    }).lean();
    if (!existing) continue;

    const merged = buildMergedDocumentState(existing, item, now);
    await PublicJob.updateOne(
      { _id: existing._id },
      {
        $set: merged.hasMeaningfulChange || merged.sourceAdded ? merged.setFields : { missedRunCount: 0 },
        $max: { lastSeenAt: now },
      }
    );
    if (merged.hasMeaningfulChange) {
      versionPayloads.push({
        jobId: existing._id,
        changedAt: now,
        changes: merged.changes,
        ...(merged.descriptionChanged ? { descriptionText: merged.setFields.descriptionText } : {}),
        schemaVersion: 1,
      });
    }
  }

  if (versionPayloads.length > 0) {
    await appendJobVersionsWithCap(versionPayloads);
  }

  const shouldReturnDocs = returnDocs ?? validNormalized.length <= 2000;
  let finalDocs = [];
  if (shouldReturnDocs) {
    for (let i = 0; i < validNormalized.length; i += BULK_BATCH_SIZE) {
      const slice = validNormalized.slice(i, i + BULK_BATCH_SIZE);
      const sliceFps = slice.map((j) => j.fingerprint);
      const sliceUrls = slice.map((j) => j.canonicalUrl).filter(Boolean);
      const docsSlice = await PublicJob.find({
        $or: [
          { fingerprint: { $in: sliceFps } },
          ...(sliceUrls.length > 0 ? [{ canonicalUrl: { $in: sliceUrls } }] : []),
        ],
      }).lean();
      finalDocs.push(...docsSlice);
    }
  }

  return {
    jobs: finalDocs,
    created: hasDriverCounts ? Math.max(0, Math.min(createdCount, driverInserted || createdCount)) : createdCount,
    updated: hasDriverCounts ? Math.max(updatedCount, driverModified) : updatedCount,
    unchanged: unchangedCount,
    failed: ingestErrors.length + bulkWriteErrors.length,
    errors: ingestErrors.length + bulkWriteErrors.length,
    writeErrors: bulkWriteErrors,
  };
}

/**
 * Convenience single-job wrapper delegating to `saveJobsBatch()`.
 */
export async function saveJob(rawJob, options = {}) {
  const res = await saveJobsBatch([rawJob], options);
  return {
    job: res.jobs[0] || null,
    created: res.created > 0,
    updated: res.updated > 0,
    unchanged: res.unchanged > 0,
    errors: res.errors,
  };
}
