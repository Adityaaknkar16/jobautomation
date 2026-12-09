import crypto from 'node:crypto';
import mongoose from 'mongoose';
import { env } from '../../config/env.js';
import { EmbeddingCache } from '../../models/EmbeddingCache.js';
import { safeFetch } from '../../utils/ssrf.js';
import { analyzeJobQualityFlags } from '../jobQualityFlags.js';
import { containsTermWithAliases } from '../resumeTailor.js';
import { resolveUserAiCredentials } from '../aiProvider.js';
import { normalizeRawJob, normalizeTitleAndSeniority } from './normalizer.js';

const MEMORY_EMBEDDING_CACHE = new Map();

export function clearEmbeddingCache() {
  MEMORY_EMBEDDING_CACHE.clear();
}

export function cosineSimilarity(vecA = [], vecB = []) {
  if (!Array.isArray(vecA) || !Array.isArray(vecB) || vecA.length === 0 || vecA.length !== vecB.length) {
    return 0;
  }
  let dot = 0;
  let normA = 0;
  let normB = 0;
  for (let i = 0; i < vecA.length; i += 1) {
    const a = Number(vecA[i]) || 0;
    const b = Number(vecB[i]) || 0;
    dot += a * b;
    normA += a * a;
    normB += b * b;
  }
  if (normA === 0 || normB === 0) return 0;
  return Math.max(0, Math.min(1, dot / (Math.sqrt(normA) * Math.sqrt(normB))));
}

/**
 * Pure deterministic TF-IDF-style cosine similarity fallback (zero API keys required).
 */
export function computeTfIdfCosineSimilarity(textA = '', textB = '') {
  const tokenize = (str) =>
    String(str || '')
      .toLowerCase()
      .replace(/[^a-z0-9.+#]+/g, ' ')
      .split(/\s+/)
      .filter((w) => w.length >= 2);

  const tokensA = tokenize(textA);
  const tokensB = tokenize(textB);
  if (tokensA.length === 0 || tokensB.length === 0) return 0;

  const tfA = new Map();
  const tfB = new Map();
  for (const t of tokensA) tfA.set(t, (tfA.get(t) || 0) + 1);
  for (const t of tokensB) tfB.set(t, (tfB.get(t) || 0) + 1);

  const vocab = new Set([...tfA.keys(), ...tfB.keys()]);
  let dot = 0;
  let normA = 0;
  let normB = 0;
  for (const term of vocab) {
    // Pairwise comparison without penalizing shared terms below unique noise terms
    const weight = 1.0;
    const wA = (tfA.get(term) || 0) * weight;
    const wB = (tfB.get(term) || 0) * weight;
    dot += wA * wB;
    normA += wA * wA;
    normB += wB * wB;
  }
  if (normA === 0 || normB === 0) return 0;
  return Math.max(0, Math.min(1, dot / (Math.sqrt(normA) * Math.sqrt(normB))));
}

export async function getOrCreateEmbedding({
  text = '',
  userId = null,
  userDek = null,
  fetchImpl = safeFetch,
} = {}) {
  const normalized = String(text || '').replace(/\s+/g, ' ').trim().slice(0, 4000);
  if (!normalized) return null;

  const contentHash = crypto.createHash('sha256').update(normalized).digest('hex');
  if (MEMORY_EMBEDDING_CACHE.has(contentHash)) {
    return MEMORY_EMBEDDING_CACHE.get(contentHash);
  }
  if (mongoose.connection?.readyState === 1) {
    try {
      const existing = await EmbeddingCache.findOne({ contentHash }).lean();
      if (existing?.vector?.length > 0) {
        MEMORY_EMBEDDING_CACHE.set(contentHash, existing.vector);
        return existing.vector;
      }
    } catch {
      // Fallback to compute
    }
  }

  let creds = null;
  if (userId && userDek) {
    try {
      creds = await resolveUserAiCredentials({ userId, userDek });
    } catch {
      creds = null;
    }
  } else if (env.geminiApiKey) {
    creds = { provider: 'gemini', apiKey: env.geminiApiKey };
  } else if (env.openrouterApiKey) {
    creds = { provider: 'openrouter', apiKey: env.openrouterApiKey };
  }

  if (!creds?.apiKey) return null;

  try {
    let vector = null;
    let modelName = '';
    if (creds.provider === 'gemini') {
      modelName = 'gemini-embedding-001';
      const url = `https://generativelanguage.googleapis.com/v1beta/models/${modelName}:embedContent`;
      const res = await fetchImpl(url, {
        method: 'POST',
        allowedHosts: ['generativelanguage.googleapis.com'],
        timeoutMs: 8000,
        headers: {
          'Content-Type': 'application/json',
          'x-goog-api-key': creds.apiKey,
        },
        body: JSON.stringify({
          model: `models/${modelName}`,
          content: { parts: [{ text: normalized }] },
        }),
      });
      if (res.ok) {
        const json = JSON.parse(res.text || '{}');
        vector = Array.isArray(json?.embedding?.values) ? json.embedding.values : null;
      }
    } else if (creds.provider === 'openrouter') {
      modelName = 'openai/text-embedding-3-small';
      const res = await fetchImpl('https://openrouter.ai/api/v1/embeddings', {
        method: 'POST',
        allowedHosts: ['openrouter.ai'],
        timeoutMs: 8000,
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${creds.apiKey}`,
        },
        body: JSON.stringify({ model: modelName, input: normalized }),
      });
      if (res.ok) {
        const json = JSON.parse(res.text || '{}');
        vector = Array.isArray(json?.data?.[0]?.embedding) ? json.data[0].embedding : null;
      }
    }

    if (vector && vector.length > 0) {
      MEMORY_EMBEDDING_CACHE.set(contentHash, vector);
      if (mongoose.connection?.readyState === 1) {
        await EmbeddingCache.updateOne(
          { contentHash },
          {
            $set: {
              contentHash,
              provider: creds.provider,
              model: modelName,
              vector,
            },
          },
          { upsert: true }
        ).catch(() => {});
      }
      return vector;
    }
  } catch {
    // Graceful fallback to TF-IDF cosine
  }
  return null;
}

/**
 * Evaluate deterministic hard filters before scoring; returns stage + reason if dropped.
 */
export function evaluateHardFilters({ job = {}, roleProfile = {}, now = new Date() } = {}) {
  const companyLower = String(job.company || '').trim().toLowerCase();
  const textBlob = `${job.title || ''}\n${job.descriptionText || job.description || ''}`.toLowerCase();

  if (job.status === 'closed' || job.lifecycleStatus === 'closed') {
    return { passed: false, stage: 'closed_job', reason: 'Job status is closed.' };
  }
  if (job.validThrough && new Date(job.validThrough).getTime() < now.getTime()) {
    return { passed: false, stage: 'expired_job', reason: 'Job validThrough date has passed.' };
  }

  const excludedCompanies = (roleProfile.excludedCompanies || [])
    .map((c) => String(c || '').trim().toLowerCase())
    .filter(Boolean);
  const hitCompany = excludedCompanies.find((c) => companyLower.includes(c));
  if (hitCompany) {
    return {
      passed: false,
      stage: 'excluded_company',
      reason: `Company "${job.company}" matches excluded company "${hitCompany}".`,
    };
  }

  const excludedKeywords = [
    ...(roleProfile.excludedKeywords || []),
    ...(roleProfile.avoidSkills || []),
  ]
    .map((k) => String(k || '').trim().toLowerCase())
    .filter(Boolean);
  const hitKeyword = excludedKeywords.find((kw) => containsTermWithAliases(textBlob, kw));
  if (hitKeyword) {
    return {
      passed: false,
      stage: 'excluded_keyword',
      reason: `Matches excluded keyword or avoided skill: "${hitKeyword}".`,
    };
  }

  const userLocsLower = (roleProfile.locations || []).map((l) => String(l).toLowerCase());
  const jobCountryLower = String(job.country || '').toLowerCase();
  const jobLocText = `${(job.locations || []).join(' ')} ${job.location || ''}`.toLowerCase();
  const isRemote = job.remoteType === 'remote' || job.workMode === 'remote';
  const isIndiaUser =
    Boolean(roleProfile.remoteFromIndia) || userLocsLower.some((l) => l.includes('india'));

  if (!isRemote && isIndiaUser && jobCountryLower && jobCountryLower !== 'india' && jobCountryLower !== 'worldwide') {
    const allowedInProfile = userLocsLower.some((l) => jobCountryLower.includes(l) || jobLocText.includes(l));
    if (!allowedInProfile) {
      return {
        passed: false,
        stage: 'wrong_country',
        reason: `Onsite/Hybrid role in "${job.country}" outside allowed India / target locations.`,
      };
    }
  }

  if (
    isRemote &&
    isIndiaUser &&
    !roleProfile.allowWorldwideRemote &&
    jobCountryLower &&
    jobCountryLower !== 'india'
  ) {
    return {
      passed: false,
      stage: 'wrong_country',
      reason: `Remote restriction (${job.country}) does not include India.`,
    };
  }

  if (
    isRemote &&
    /\b(us\s*only|u\.s\.\s*only|united states only|eu\s*only|uk\s*only|must reside in the us)\b/i.test(
      `${jobLocText} ${job.descriptionText || ''}`
    ) &&
    isIndiaUser
  ) {
    return {
      passed: false,
      stage: 'wrong_country',
      reason: 'Remote role explicitly restricts work authorization/residency to another country.',
    };
  }

  return { passed: true, stage: null, reason: null };
}

/**
 * Explainable 6-factor weighted scoring (total 0..100):
 *  - Title match (exact, alias, semantic)        30%
 *  - Required skills overlap                     30%
 *  - Seniority & experience fit                  15%
 *  - Location & remote fit                       10%
 *  - Salary fit (neutral if missing)              5%
 *  - Freshness                                   10%
 */
export function scoreJobAgainstRoleProfile({
  job = {},
  roleProfile = {},
  masterResumeText = '',
  semanticSimilarity = null,
  now = new Date(),
} = {}) {
  const normalized = job.normalizedTitle ? job : normalizeRawJob(job, { now });
  const titleLower = String(normalized.title || '').toLowerCase();
  const normTitleLower = String(normalized.normalizedTitle || '').toLowerCase();
  const jdLower = `${titleLower}\n${normalized.descriptionText || ''}`;

  const whyMatched = [];
  const whatsMissing = [];

  // Precompute semantic similarity via TF-IDF cosine if embeddings vector similarity not pre-supplied
  const profileSummaryText = [
    ...(roleProfile.targetTitles || []).map((t) => t.title),
    ...(roleProfile.titleSynonyms || []).map((t) => t.title),
    ...(roleProfile.mustHaveSkills || []),
    ...(roleProfile.niceToHaveSkills || []),
    masterResumeText.slice(0, 1500),
  ]
    .filter(Boolean)
    .join(' ');
  const semSim =
    semanticSimilarity !== null
      ? Math.max(0, Math.min(1, Number(semanticSimilarity) || 0))
      : computeTfIdfCosineSimilarity(profileSummaryText, `${normalized.title}\n${normalized.descriptionText}`);

  // 1. Title match (0..30)
  const targetEntries = [
    ...(roleProfile.targetTitles || []).map((t) => ({ ...t, baseWeight: t.weight || 1 })),
    ...(roleProfile.titleSynonyms || []).map((t) => ({ ...t, baseWeight: (t.weight || 0.8) * 0.9 })),
  ];

  let bestTitleRatio = 0;
  let matchedTitleLabel = '';
  for (const entry of targetEntries) {
    const rawTarget = String(entry.title || '').trim();
    if (!rawTarget) continue;
    const { normalizedTitle: normTarget } = normalizeTitleAndSeniority(rawTarget);
    if (normTitleLower === normTarget || normTitleLower === rawTarget.toLowerCase()) {
      const candidateRatio = Math.min(1, 1.0 * Math.min(1.2, entry.baseWeight));
      if (candidateRatio > bestTitleRatio) {
        bestTitleRatio = candidateRatio;
        matchedTitleLabel = rawTarget;
      }
    } else if (
      containsTermWithAliases(normTitleLower, normTarget) ||
      containsTermWithAliases(titleLower, rawTarget)
    ) {
      const candidateRatio = Math.min(0.92, 0.85 * Math.min(1.1, entry.baseWeight));
      if (candidateRatio > bestTitleRatio) {
        bestTitleRatio = candidateRatio;
        matchedTitleLabel = rawTarget;
      }
    } else {
      const targetTokens = normTarget.split(/\s+/).filter((w) => w.length >= 2);
      const overlap = targetTokens.filter((tok) => containsTermWithAliases(normTitleLower, tok));
      if (overlap.length > 0 && targetTokens.length > 0) {
        const ratio = (overlap.length / targetTokens.length) * 0.72 * Math.min(1, entry.baseWeight);
        if (ratio > bestTitleRatio) {
          bestTitleRatio = ratio;
          matchedTitleLabel = rawTarget;
        }
      }
    }
  }

  // Blend semantic similarity modestly into title score when keywords aren't literal
  const titleScore = Math.min(30, Math.round(Math.max(bestTitleRatio, semSim * 0.55) * 30));
  if (matchedTitleLabel && titleScore >= 18) {
    whyMatched.push(`Title aligns with "${matchedTitleLabel}" (${titleScore}/30).`);
  } else if (targetEntries.length > 0) {
    whatsMissing.push(`Title differs from target roles (${targetEntries.slice(0, 2).map((t) => t.title).join(', ')}).`);
  }

  // 2. Skills overlap (0..30)
  const mustHave = (roleProfile.mustHaveSkills || []).map((s) => String(s || '').trim()).filter(Boolean);
  const niceHave = (roleProfile.niceToHaveSkills || []).map((s) => String(s || '').trim()).filter(Boolean);

  const matchedMust = mustHave.filter((s) => containsTermWithAliases(jdLower, s));
  const missingMust = mustHave.filter((s) => !containsTermWithAliases(jdLower, s));
  const matchedNice = niceHave.filter((s) => containsTermWithAliases(jdLower, s));

  let skillsRatio = 0;
  if (mustHave.length > 0 && niceHave.length > 0) {
    const mustRatio = matchedMust.length / Math.min(mustHave.length, Math.max(3, Math.ceil(mustHave.length * 0.7)));
    const niceRatio = matchedNice.length / Math.max(1, Math.min(niceHave.length, 4));
    skillsRatio = Math.min(1, mustRatio) * 0.78 + Math.min(1, niceRatio) * 0.22;
  } else if (mustHave.length > 0) {
    skillsRatio = Math.min(1, matchedMust.length / Math.min(mustHave.length, 4));
  } else if (niceHave.length > 0) {
    skillsRatio = Math.min(1, matchedNice.length / Math.min(niceHave.length, 4));
  } else {
    skillsRatio = semSim * 0.7;
  }

  const skillsScore = Math.min(30, Math.round((skillsRatio * 0.85 + semSim * 0.15) * 30));
  const allMatchedSkills = Array.from(new Set([...matchedMust, ...matchedNice]));
  if (allMatchedSkills.length > 0) {
    whyMatched.push(`Matched skills: ${allMatchedSkills.slice(0, 5).join(', ')} (${skillsScore}/30).`);
  }
  if (missingMust.length > 0 && missingMust.length <= 4) {
    whatsMissing.push(`Skills not mentioned: ${missingMust.join(', ')}.`);
  } else if (missingMust.length > 4) {
    whatsMissing.push(`Missing ${missingMust.length} target skills (e.g. ${missingMust.slice(0, 3).join(', ')}).`);
  }

  // 3. Seniority & experience fit (0..15)
  const toFinite = (val, fallback = 0) => {
    const n = Number(val);
    return Number.isFinite(n) ? n : fallback;
  };
  const profMin = toFinite(roleProfile.experienceMin ?? 0, 0);
  const profMax = toFinite(roleProfile.experienceMax ?? 5, 5);
  let expScore = 11;
  if (normalized.experienceMin != null || normalized.experienceMax != null) {
    const jobMin = toFinite(normalized.experienceMin ?? 0, 0);
    const jobMax =
      normalized.experienceMax != null ? toFinite(normalized.experienceMax, jobMin + 4) : jobMin + 4;
    if (profMax >= jobMin && profMin <= jobMax) {
      expScore = 15;
      whyMatched.push(`Experience requirement (${jobMin}${jobMax ? `-${jobMax}` : '+'} yrs) matches your range.`);
    } else if (jobMin - profMax <= 2 && jobMin > profMax) {
      expScore = 9;
      whatsMissing.push(`Slight experience stretch (${jobMin}+ yrs vs ${profMax} yrs max).`);
    } else {
      expScore = 2;
      whatsMissing.push(`Experience mismatch (${jobMin}+ yrs required vs ${profMin}-${profMax} yrs).`);
    }
  } else if (normalized.seniority) {
    const wantsEntry = profMax <= 2;
    if (wantsEntry && (normalized.seniority === 'senior' || normalized.seniority === 'staff' || normalized.seniority === 'lead' || normalized.seniority === 'manager')) {
      expScore = 3;
      whatsMissing.push(`Seniority "${normalized.seniority}" exceeds ${profMin}-${profMax} yr profile.`);
    } else if (wantsEntry && (normalized.seniority === 'intern' || normalized.seniority === 'junior')) {
      expScore = 15;
      whyMatched.push(`Entry/junior seniority matches ${profMin}-${profMax} yr range.`);
    }
  }

  // 4. Location & remote fit (0..10)
  const wantedLocs = (roleProfile.locations || []).map((l) => String(l).toLowerCase());
  const jobLocBlob = `${(normalized.locations || []).join(' ')} ${normalized.country || ''}`.toLowerCase();
  const isRemoteJob = normalized.remoteType === 'remote';
  let locationScore = 5;

  if (isRemoteJob && (roleProfile.remoteFromIndia || roleProfile.allowWorldwideRemote)) {
    const isIndiaOrGlobal =
      !normalized.country ||
      /india|worldwide/i.test(normalized.country) ||
      /\b(anywhere|global|worldwide|india)\b/i.test(jobLocBlob);
    locationScore = isIndiaOrGlobal ? 10 : 6;
    if (isIndiaOrGlobal) whyMatched.push(`Remote-compatible location (${normalized.country || 'Worldwide'}).`);
  } else if (wantedLocs.some((l) => l && l !== 'remote' && jobLocBlob.includes(l))) {
    locationScore = 10;
    whyMatched.push(`Location matches target (${normalized.locations.join(', ')}).`);
  } else if (normalized.remoteType === 'hybrid' && roleProfile.remoteFromIndia && /india/i.test(normalized.country || '')) {
    locationScore = 8;
  } else if (!normalized.location) {
    locationScore = 5;
  } else {
    locationScore = 2;
    whatsMissing.push(`Location "${normalized.location}" is outside preferred cities.`);
  }

  // 5. Salary fit (0..5, neutral 5 if undisclosed)
  let salaryScore = 5;
  const minSalaryTarget = toFinite(roleProfile.minSalary, 0);
  if (minSalaryTarget > 0 && (normalized.salaryMax || normalized.salaryMin)) {
    const offeredHigh = toFinite(normalized.salaryMax ?? normalized.salaryMin, 0);
    if (offeredHigh > 0) {
      if (offeredHigh >= minSalaryTarget) {
        salaryScore = 5;
        whyMatched.push('Listed salary meets your minimum threshold.');
      } else if (offeredHigh >= minSalaryTarget * 0.85) {
        salaryScore = 3;
        whatsMissing.push('Listed salary slightly below target minimum.');
      } else {
        salaryScore = 1;
        whatsMissing.push('Listed salary below your target minimum.');
      }
    }
  }

  // 6. Freshness (0..10)
  let freshnessScore = 6;
  if (normalized.postedAt) {
    const postedMs = new Date(normalized.postedAt).getTime();
    if (Number.isFinite(postedMs)) {
      const ageHours = Math.max(0, (now.getTime() - postedMs) / 3600000);
      if (ageHours <= 24) freshnessScore = 10;
      else if (ageHours <= 72) freshnessScore = 9;
      else if (ageHours <= 7 * 24) freshnessScore = 7;
      else if (ageHours <= 14 * 24) freshnessScore = 5;
      else if (ageHours <= 30 * 24) freshnessScore = 3;
      else freshnessScore = 1;
    }
  }

  const clampSub = (val, max, fallback = 0) => {
    const n = Number(val);
    if (!Number.isFinite(n)) return fallback;
    return Math.max(0, Math.min(max, Math.round(n)));
  };
  const finalTitleScore = clampSub(titleScore, 30, 0);
  const finalSkillsScore = clampSub(skillsScore, 30, 0);
  const finalExpScore = clampSub(expScore, 15, 11);
  const finalLocationScore = clampSub(locationScore, 10, 5);
  const finalSalaryScore = clampSub(salaryScore, 5, 5);
  const finalFreshnessScore = clampSub(freshnessScore, 10, 6);
  const safeSemSim = Number.isFinite(Number(semSim)) ? Math.max(0, Math.min(1, Number(semSim))) : 0;

  const totalScore = Math.max(
    0,
    Math.min(
      100,
      finalTitleScore +
        finalSkillsScore +
        finalExpScore +
        finalLocationScore +
        finalSalaryScore +
        finalFreshnessScore
    )
  );

  const qualityFlags = analyzeJobQualityFlags({
    description: normalized.descriptionText,
    postedDate: normalized.postedAt,
    salaryRangeText:
      normalized.salaryRangeText ||
      (normalized.salaryMin ? `${normalized.currency || ''} ${normalized.salaryMin}` : ''),
    repostCount: job.repostCount || 1,
    now,
  });

  if (whyMatched.length === 0) {
    whyMatched.push(
      semSim >= 0.25
        ? `Semantic overlap (${Math.round(semSim * 100)}%) with your role profile.`
        : 'Partial keyword overlap with your profile.'
    );
  }

  return {
    normalized,
    matchScore: totalScore,
    scoreBreakdown: {
      titleScore: finalTitleScore,
      skillsScore: finalSkillsScore,
      experienceScore: finalExpScore,
      locationScore: finalLocationScore,
      salaryScore: finalSalaryScore,
      freshnessScore: finalFreshnessScore,
      title: finalTitleScore,
      skills: finalSkillsScore,
      experience: finalExpScore,
      location: finalLocationScore,
      salary: finalSalaryScore,
      freshness: finalFreshnessScore,
      semanticSimilarity: Number(safeSemSim.toFixed(3)),
    },
    whyMatched,
    whatsMissing,
    matchedSkills: allMatchedSkills,
    qualityFlags,
  };
}
