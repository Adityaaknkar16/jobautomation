import crypto from 'node:crypto';
import mongoose from 'mongoose';
import { AlertSettings } from '../../models/AlertSettings.js';
import { DealbreakerConfig } from '../../models/DealbreakerConfig.js';
import { DiscoveredJob } from '../../models/DiscoveredJob.js';
import { DiscoveryEvent } from '../../models/DiscoveryEvent.js';
import { DiscoveryRun } from '../../models/DiscoveryRun.js';
import { DiscoveryRunState } from '../../models/DiscoveryRunState.js';
import { JobVersion } from '../../models/JobVersion.js';
import { Profile } from '../../models/Profile.js';
import { PublicJob } from '../../models/PublicJob.js';
import { Resume } from '../../models/Resume.js';
import { Source } from '../../models/Source.js';
import { User } from '../../models/User.js';
import { recordRawPayloadIfEnabled, saveJobsBatch } from '../storage/saveJobService.js';
import { upsertUserJobForSharedJob } from '../storage/userJobRepository.js';
import { decryptDataKey, decryptField, encryptField } from '../../utils/encryption.js';
import { isForbiddenJobHost, safeFetch, validateOutboundUrl } from '../../utils/ssrf.js';
import {
  decryptDiscoveredJobDoc,
  decryptProfileDoc,
  decryptResumeDoc,
  encryptDiscoveredJobFields,
} from '../fieldCrypto.js';
import { sendTransactionalEmail } from '../mailer.js';
import { evaluateShouldIApply } from '../applyVerdict.js';
import { discoverFromAdapter as runAdapterDiscover } from './adapters.js';
import { classifyDiscoveryError, DEFAULT_HOST_RATE_LIMIT_MS, checkRobotsPolicy, politeFetch } from './httpClient.js';
import { detectAtsFromHtml, extractJobWithAiFallback, extractJsonLdJobPostings, extractMicrodataJobPostings } from './extractors.js';
import { evaluateHardFilters, getOrCreateEmbedding, cosineSimilarity, scoreJobAgainstRoleProfile } from './matchingEngine.js';
import { normalizeRawJob, shingleSimilarity } from './normalizer.js';
import { getOrGenerateRoleProfile } from './roleProfileService.js';
import { parseAtsBoardFromUrl } from './companyDiscovery.js';
import { extractHostFromInput, recordComplianceHttpOutcome } from './complianceGate.js';
import { classifyJobLocationTier, extractEligibilityWithAiFallback } from './locationEligibility.js';

async function withSourceTimeout(promise, ms, label = 'Source request') {
  if (!ms || ms <= 0) return promise;
  let timer;
  try {
    return await Promise.race([
      promise,
      new Promise((_, reject) => {
        timer = setTimeout(() => {
          const err = new Error(`${label} timed out after ${ms}ms`);
          err.name = 'AbortError';
          err.code = 'TIMEOUT';
          reject(err);
        }, ms);
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}

const SOURCE_PRIORITY = {
  career_page: 100,
  greenhouse: 95,
  lever: 95,
  ashby: 95,
  workable: 95,
  smartrecruiters: 95,
  recruitee: 95,
  teamtailor: 95,
  personio: 95,
  sitemap: 85,
  rss: 80,
  themuse: 50,
  remotive: 45,
  remoteok: 45,
  arbeitnow: 45,
  himalayas: 45,
  jobicy: 40,
  workingnomads: 40,
  hn_hiring: 35,
  adzuna: 30,
  jooble: 25,
  manual: 20,
};

export function getApplyUrlPriority(platform = '', url = '') {
  const base = SOURCE_PRIORITY[String(platform || '').split(':')[0]] ?? 20;
  // Direct company ATS/careers domain outranks aggregator links
  if (/greenhouse\.io|lever\.co|ashbyhq\.com|workable\.com|smartrecruiters\.com|recruitee\.com|personio\.|teamtailor\./i.test(url)) {
    return Math.max(base, 95);
  }
  return base;
}

export function chooseBestApplyUrl(existingPlatform, existingUrl, incomingPlatform, incomingUrl) {
  if (!existingUrl) return { url: incomingUrl, platform: incomingPlatform };
  if (!incomingUrl) return { url: existingUrl, platform: existingPlatform };
  const pExisting = getApplyUrlPriority(existingPlatform, existingUrl);
  const pIncoming = getApplyUrlPriority(incomingPlatform, incomingUrl);
  return pIncoming > pExisting
    ? { url: incomingUrl, platform: incomingPlatform }
    : { url: existingUrl, platform: existingPlatform };
}

function buildDiffChanges(existingDoc, decodedExisting, incomingNorm, newScore) {
  const changes = [];
  if (existingDoc.title !== incomingNorm.title) {
    changes.push(`Title changed from "${existingDoc.title}" to "${incomingNorm.title}"`);
  }
  if ((existingDoc.salaryMin ?? null) !== (incomingNorm.salaryMin ?? null) || (existingDoc.salaryMax ?? null) !== (incomingNorm.salaryMax ?? null)) {
    changes.push('Compensation details updated');
  }
  if (decodedExisting.location !== incomingNorm.location && incomingNorm.location) {
    changes.push(`Location updated to "${incomingNorm.location}"`);
  }
  if (existingDoc.rawHash && incomingNorm.rawHash && existingDoc.rawHash !== incomingNorm.rawHash && changes.length === 0) {
    changes.push('Job description content updated');
  }
  if (existingDoc.lifecycleStatus === 'closed') {
    changes.push('Role re-opened after previous closure');
  }
  if (Math.abs((existingDoc.matchScore ?? 0) - newScore) >= 10) {
    changes.push(`Match score updated (${existingDoc.matchScore ?? 0}% -> ${newScore}%)`);
  }
  return changes;
}

/**
 * Locate an existing duplicate job for a user using 3-tier dedupe:
 * 1) canonicalUrlHash, 2) dedupeKey (company + normalizedTitle + location), 3) shingle similarity >= 0.85.
 */
export async function findExistingDuplicate({ userId, normalizedJob }) {
  const byUrl = await DiscoveredJob.findOne({
    userId,
    canonicalUrlHash: normalizedJob.canonicalUrlHash,
  });
  if (byUrl) return { doc: byUrl, matchType: 'canonical_url' };

  if (normalizedJob.dedupeKey) {
    const byKey = await DiscoveredJob.findOne({
      userId,
      dedupeKey: normalizedJob.dedupeKey,
    });
    if (byKey) return { doc: byKey, matchType: 'fingerprint' };
  }

  if (Array.isArray(normalizedJob.shingles) && normalizedJob.shingles.length >= 6) {
    const candidates = await DiscoveredJob.find({
      userId,
      shingles: { $in: normalizedJob.shingles.slice(0, 8) },
    })
      .limit(10)
      .exec();

    for (const cand of candidates) {
      const sim = shingleSimilarity(cand.shingles || [], normalizedJob.shingles);
      if (sim >= 0.85) {
        return { doc: cand, matchType: 'shingle_similarity', similarity: sim };
      }
    }
  }

  return null;
}

export async function upsertNormalizedDiscoveredJob({
  userId,
  dek,
  sourceId,
  normalizedJob,
  scored,
  verdictRes,
  now = new Date(),
}) {
  const existingHit = await findExistingDuplicate({ userId, normalizedJob });

  const encrypted = {
    ...encryptDiscoveredJobFields(
      {
        link: normalizedJob.applyUrl,
        location: normalizedJob.location,
        description: normalizedJob.descriptionText,
      },
      dek
    ),
    applyUrlEncrypted: encryptField(normalizedJob.applyUrl || '', dek),
    descriptionHtmlEncrypted: encryptField(normalizedJob.descriptionHtmlSanitized || '', dek),
  };

  if (existingHit?.doc) {
    const doc = existingHit.doc;
    const decoded = decryptDiscoveredJobDoc(doc.toObject ? doc.toObject() : doc, dek);
    const changes = buildDiffChanges(doc, decoded, normalizedJob, scored.matchScore);
    const bestApply = chooseBestApplyUrl(
      doc.platform,
      decoded.applyUrl || decoded.link,
      normalizedJob.platform,
      normalizedJob.applyUrl
    );

    const existingSources = Array.isArray(doc.sources) ? [...doc.sources] : [];
    const alreadyTagged = existingSources.some(
      (s) => s.source === normalizedJob.source && s.sourceJobId === normalizedJob.sourceJobId
    );
    if (!alreadyTagged) {
      existingSources.push({
        source: normalizedJob.source,
        sourceJobId: normalizedJob.sourceJobId || '',
        applyUrl: normalizedJob.applyUrl || '',
        discoveredAt: now,
      });
    }

    const oldPostedMs = doc.postedDate ? new Date(doc.postedDate).getTime() : 0;
    const newPostedMs = normalizedJob.postedAt ? new Date(normalizedJob.postedAt).getTime() : 0;
    const isRepost = oldPostedMs > 0 && newPostedMs > oldPostedMs + 12 * 3600 * 1000;

    if (changes.length > 0) {
      const diffHistory = Array.isArray(doc.diffHistory) ? [...doc.diffHistory] : [];
      diffHistory.push({ changedAt: now, changes });
      doc.diffHistory = diffHistory.slice(-10);
    }

    doc.lastSeenAt = now;
    doc.missedRunCount = 0;
    doc.lifecycleStatus = 'open';
    doc.sources = existingSources;
    doc.matchScore = scored.matchScore;
    doc.scoringVersion = 2;
    doc.scoreBreakdown = scored.scoreBreakdown;
    doc.whyMatched = scored.whyMatched;
    doc.whatsMissing = scored.whatsMissing;
    doc.verdict = verdictRes.verdict;
    doc.verdictReasons = verdictRes.topReasons;
    doc.qualityFlags = scored.qualityFlags;
    doc.rawHash = normalizedJob.rawHash;
    if (isRepost) doc.repostCount = (doc.repostCount || 1) + 1;
    if (bestApply.url !== (decoded.applyUrl || decoded.link)) {
      doc.linkEncrypted = encryptField(bestApply.url, dek);
      doc.applyUrlEncrypted = encryptField(bestApply.url, dek);
    }
    if (changes.some((c) => c.includes('description') || c.includes('Compensation'))) {
      doc.descriptionEncrypted = encrypted.descriptionEncrypted;
      doc.descriptionHtmlEncrypted = encrypted.descriptionHtmlEncrypted;
      doc.salaryMin = normalizedJob.salaryMin;
      doc.salaryMax = normalizedJob.salaryMax;
      doc.currency = normalizedJob.currency;
      doc.salaryPeriod = normalizedJob.salaryPeriod;
      doc.salaryRangeText = normalizedJob.salaryRangeText;
    }

    await doc.save();
    return { action: changes.length > 0 || isRepost ? 'updated' : 'seen', id: String(doc._id) };
  }

  try {
    const created = await DiscoveredJob.create({
      userId,
      sourceId,
      platform: normalizedJob.platform,
      company: normalizedJob.company,
      companyDomain: normalizedJob.companyDomain,
      title: normalizedJob.title,
      normalizedTitle: normalizedJob.normalizedTitle,
      locations: normalizedJob.locations,
      remoteType: normalizedJob.remoteType,
      country: normalizedJob.country,
      salaryMin: normalizedJob.salaryMin,
      salaryMax: normalizedJob.salaryMax,
      currency: normalizedJob.currency,
      salaryPeriod: normalizedJob.salaryPeriod,
      salaryRangeText: normalizedJob.salaryRangeText,
      employmentType: normalizedJob.employmentType,
      seniority: normalizedJob.seniority,
      experienceMin: normalizedJob.experienceMin,
      experienceMax: normalizedJob.experienceMax,
      skills: normalizedJob.skills,
      canonicalUrl: normalizedJob.canonicalUrl,
      canonicalUrlHash: normalizedJob.canonicalUrlHash,
      dedupeKey: normalizedJob.dedupeKey,
      jdFingerprint: normalizedJob.jdFingerprint,
      shingles: normalizedJob.shingles,
      shingleHash: normalizedJob.shingleHash,
      rawHash: normalizedJob.rawHash,
      sourceJobId: normalizedJob.sourceJobId,
      sources: [
        {
          source: normalizedJob.source,
          sourceJobId: normalizedJob.sourceJobId || '',
          applyUrl: normalizedJob.applyUrl || '',
          discoveredAt: now,
        },
      ],
      workMode: normalizedJob.workMode,
      jobType: normalizedJob.jobType,
      region: normalizedJob.region,
      postedDate: normalizedJob.postedAt,
      validThrough: normalizedJob.validThrough,
      firstSeenAt: now,
      lastSeenAt: now,
      missedRunCount: 0,
      lifecycleStatus: 'open',
      confidence: normalizedJob.confidence,
      matchScore: scored.matchScore,
      scoringVersion: 2,
      scoreBreakdown: scored.scoreBreakdown,
      whyMatched: scored.whyMatched,
      whatsMissing: scored.whatsMissing,
      verdict: verdictRes.verdict,
      verdictReasons: verdictRes.topReasons,
      qualityFlags: scored.qualityFlags,
      repostCount: 1,
      status: 'new',
      discoveredAt: now,
      ...encrypted,
    });
    return { action: 'created', id: String(created._id) };
  } catch (err) {
    if (err?.code === 11000) return { action: 'seen', id: null };
    throw err;
  }
}

/**
 * Mark jobs owned by a source as unseen (+1 missedRunCount) and close any missing for >= 2 runs.
 */
export async function reconcileMissedJobsForSource({
  userId,
  sourceId,
  seenUrlHashes = new Set(),
  now = new Date(),
}) {
  const unseen = await DiscoveredJob.find({
    userId,
    sourceId,
    lifecycleStatus: 'open',
    canonicalUrlHash: { $nin: Array.from(seenUrlHashes) },
  });

  let closedCount = 0;
  for (const job of unseen) {
    const nextMissed = (job.missedRunCount || 0) + 1;
    job.missedRunCount = nextMissed;
    if (nextMissed >= 2) {
      job.lifecycleStatus = 'closed';
      const diffs = Array.isArray(job.diffHistory) ? [...job.diffHistory] : [];
      diffs.push({ changedAt: now, changes: ['Posting removed from source (marked closed after 2 missed runs)'] });
      job.diffHistory = diffs.slice(-10);
      closedCount += 1;
    }
    await job.save();
  }
  return closedCount;
}

/**
 * Mark shared public jobs (`jobs`) seen by `sourceName` as missed (+1 missedRunCount) when absent,
 * closing them after 2 consecutive missed runs and clearing embeddings to reclaim Atlas storage.
 */
export async function reconcileClosedSharedJobsForSource({
  sourceName,
  seenFingerprints = new Set(),
  now = new Date(),
}) {
  if (!sourceName) return 0;
  const openUnseen = await PublicJob.find({
    status: 'open',
    'sources.name': sourceName,
    fingerprint: { $nin: Array.from(seenFingerprints) },
  });

  let closedCount = 0;
  for (const job of openUnseen) {
    const nextMissed = (job.missedRunCount || 0) + 1;
    job.missedRunCount = nextMissed;
    if (nextMissed >= 2) {
      job.status = 'closed';
      job.closedAt = now;
      job.embedding = undefined;
      closedCount += 1;
      await JobVersion.create({
        jobId: job._id,
        changedAt: now,
        changes: [{ field: 'status', oldValue: 'open', newValue: 'closed' }],
        schemaVersion: 1,
      }).catch(() => {});
    }
    await job.save();
  }
  return closedCount;
}

/**
 * Execute one source run for a user with hard filters, 6-factor scoring, dedupe, lifecycle reconciliation,
 * structured event telemetry, and auto-disable after 5 consecutive failures.
 */
export async function runSingleSourceDiscovery({
  userId,
  userDek,
  source,
  roleProfile,
  profile,
  masterText,
  dealbreakers,
  fetchImpl = safeFetch,
  rateLimitMs = DEFAULT_HOST_RATE_LIMIT_MS,
  sleepImpl,
  now = new Date(),
  persistExcluded = false,
  sourceTimeoutMs = 30000,
}) {
  const startedAt = Date.now();
  try {
    const adapterRes = await withSourceTimeout(
      runAdapterDiscover(source, {
        fetchImpl,
        rateLimitMs,
        sleepImpl,
        userId,
        userDek,
        privacyMode: true,
        profile,
      }),
      sourceTimeoutMs,
      source.name || source.platform || 'Discovery source'
    );

    if (adapterRes.notModified) {
      source.lastRunAt = now;
      source.lastRunStatus = 'success';
      source.consecutiveFailures = 0;
      source.lastErrorReason = '';
      source.lastRunMessage = '304 Not Modified (cached ETag/Last-Modified)';
      source.lastDurationMs = Date.now() - startedAt;
      await source.save();
      return {
        sourceId: String(source._id),
        name: source.name,
        platform: source.platform,
        status: 'success',
        notModified: true,
        fetched: 0,
        matched: 0,
        storedNew: 0,
        updatedCount: 0,
        closedCount: 0,
      };
    }

    const rawJobs = adapterRes.jobs || [];
    const unnormalizedRaw = adapterRes.rawJobs || rawJobs;
    if (source.captureRawPayloads) {
      await recordRawPayloadIfEnabled({
        sourceDoc: source,
        rawText: JSON.stringify(unnormalizedRaw),
        now,
      }).catch(() => {});
    }

    const seenFingerprints = new Set();
    let matchedCount = 0;
    let storedNew = 0;
    let updatedCount = 0;
    let droppedCount = 0;
    const matchedEntries = [];

    // Precompute profile embedding once per run when an AI key exists (gracefully null -> TF-IDF fallback)
    const profileVecText = [
      ...(roleProfile.targetTitles || []).map((t) => t.title),
      ...(roleProfile.mustHaveSkills || []),
      masterText.slice(0, 1200),
    ]
      .filter(Boolean)
      .join(' ');
    const profileVec =
      fetchImpl === safeFetch
        ? await getOrCreateEmbedding({ text: profileVecText, userId, userDek, fetchImpl }).catch(() => null)
        : null;

    const sourceKeywords = (source.keywords || []).map((k) => k.trim().toLowerCase()).filter(Boolean);

    for (let idx = 0; idx < rawJobs.length; idx += 1) {
      const normJob = rawJobs[idx];
      if (!normJob.applyUrl || !normJob.canonicalUrlHash) continue;

      if (sourceKeywords.length > 0) {
        const blob = `${normJob.title} ${normJob.company} ${normJob.descriptionText}`.toLowerCase();
        if (!sourceKeywords.some((k) => blob.includes(k))) continue;
      }

      const hardCheck = evaluateHardFilters({ job: normJob, roleProfile, now });
      if (!hardCheck.passed) {
        if (!persistExcluded || hardCheck.stage !== 'wrong_country') {
          droppedCount += 1;
          continue;
        }
      }

      let eligibility = null;
      if (fetchImpl === safeFetch && userId) {
        eligibility = await extractEligibilityWithAiFallback({
          job: normJob,
          userId,
          userDek,
        }).catch(() => null);
      }
      const locClassification = classifyJobLocationTier({
        job: normJob,
        eligibility,
        roleProfile,
      });

      matchedCount += 1;
      let semSim = null;
      if (profileVec) {
        const jobVec = await getOrCreateEmbedding({
          text: `${normJob.title} ${normJob.descriptionText.slice(0, 1200)}`,
          userId,
          userDek,
          fetchImpl,
        }).catch(() => null);
        if (jobVec) semSim = cosineSimilarity(profileVec, jobVec);
      }

      const scored = scoreJobAgainstRoleProfile({
        job: normJob,
        roleProfile,
        masterResumeText: masterText,
        semanticSimilarity: semSim,
        now,
      });

      const verdictRes = evaluateShouldIApply({
        job: {
          company: normJob.company,
          title: normJob.title,
          location: normJob.location,
          salaryRangeText: normJob.salaryRangeText,
          jdText: normJob.descriptionText,
          postedDate: normJob.postedAt,
          matchScore: scored.matchScore,
        },
        profile,
        masterResumeText: masterText,
        dealbreakers: dealbreakers || {},
        qualityFlags: scored.qualityFlags,
        now,
      });

      matchedEntries.push({
        raw: unnormalizedRaw[idx] || normJob,
        normJob,
        scored,
        verdictRes,
        locClassification,
      });
    }

    // Persist normalized public jobs via the single `saveJobsBatch()` authority into `jobs` (`PublicJob`),
    // then link each match for this user inside `user_jobs` (`UserJob`) without duplicating full descriptions.
    const rawSourceKey = source.companyIdentifier
      ? `${source.platform}:${source.companyIdentifier}`
      : source.platform;
    const sourceKey =
      rawSourceKey.length <= 80
        ? rawSourceKey
        : `${rawSourceKey.slice(0, 67)}:${crypto.createHash('sha256').update(rawSourceKey).digest('hex').slice(0, 12)}`;

    if (matchedEntries.length > 0) {
      const batchResult = await saveJobsBatch(
        matchedEntries.map((e) => ({
          ...e.raw,
          eligibility: e.locClassification?.eligibility || e.raw?.eligibility,
          source: sourceKey,
        })),
        {
          sourceName: sourceKey,
          sourceId: source._id,
          now,
        }
      );

      storedNew = batchResult.created || 0;
      updatedCount = batchResult.updated || 0;

      const byCanon = new Map();
      const byNormKey = new Map();
      for (const pub of batchResult.jobs || []) {
        seenFingerprints.add(pub.fingerprint);
        if (pub.canonicalUrl) byCanon.set(pub.canonicalUrl, pub);
        byNormKey.set(`${pub.company.toLowerCase()}|${pub.normalizedTitle}`, pub);
      }

      for (const entry of matchedEntries) {
        const pub =
          byCanon.get(entry.normJob.canonicalUrl) ||
          byNormKey.get(
            `${String(entry.normJob.company || '').toLowerCase()}|${entry.normJob.normalizedTitle}`
          ) ||
          batchResult.jobs?.[0];

        if (pub?._id) {
          await upsertUserJobForSharedJob({
            userId,
            jobId: pub._id,
            matchScore: entry.scored.matchScore,
            verdict: entry.verdictRes.verdict,
            scoreBreakdown: entry.scored.scoreBreakdown,
            whyMatched: entry.scored.whyMatched,
            whatsMissing: entry.scored.whatsMissing,
            locationTier: entry.locClassification?.locationTier ?? 2,
            preferredCityRank: entry.locClassification?.preferredCityRank ?? 500,
            eligibilityStatus: entry.locClassification?.eligibilityStatus || 'eligible',
            eligibilityReason: entry.locClassification?.eligibilityReason || '',
            timezoneRequirement: entry.locClassification?.timezoneRequirement || '',
            scamFlagged: Boolean(pub.scam?.isFlagged),
            fresherFriendly: Boolean(pub.indiaMeta?.fresherFriendly),
            isGovernment: Boolean(pub.govtDetails?.isGovernment),
            hasSalary: Boolean(pub.salary?.min != null || pub.salary?.max != null),
            source: source.platform,
            now,
          });
        }
      }
    }

    let closedCount = 0;
    if (!adapterRes.skippedReason) {
      closedCount = await reconcileClosedSharedJobsForSource({
        sourceName: sourceKey,
        seenFingerprints,
        now,
      });
    }

    const hostForRegistry = extractHostFromInput(source.companyIdentifier || '');
    if (adapterRes.manualLinksOnly) {
      source.lastRunAt = now;
      source.enabled = false;
      source.lastRunStatus = 'disabled';
      source.autoDisabledAt = now;
      source.disabledReason = adapterRes.skippedReason || 'JS-only SPA; marked manual links only';
      source.lastRunMessage = source.disabledReason;
      source.lastDurationMs = Date.now() - startedAt;
      await source.save();
    } else {
      source.lastRunAt = now;
      source.lastRunStatus = 'success';
      source.consecutiveFailures = 0;
      source.lastErrorReason = '';
      source.lastFetchedCount = rawJobs.length;
      source.lastStoredCount = storedNew;
      source.lastUpdatedCount = updatedCount;
      source.lastClosedCount = closedCount;
      source.lastDurationMs = Date.now() - startedAt;
      source.lastRunMessage = adapterRes.skippedReason
        ? adapterRes.skippedReason
        : `Found ${rawJobs.length}, matched ${matchedCount}, +${storedNew} new, ${updatedCount} updated, ${closedCount} closed`;
      await source.save();
      if (hostForRegistry) {
        await recordComplianceHttpOutcome({
          host: hostForRegistry,
          platform: source.platform,
          companyIdentifier: source.companyIdentifier,
          statusCode: adapterRes.rawStatus || 200,
          ok: true,
        }).catch(() => {});
      }
    }

    await DiscoveryEvent.create({
      userId,
      sourceId: source._id,
      platform: source.platform,
      sourceName: source.name,
      eventType: 'source_run',
      status: adapterRes.skippedReason ? 'skipped' : 'ok',
      jobsFound: rawJobs.length,
      jobsNew: storedNew,
      jobsUpdated: updatedCount,
      jobsClosed: closedCount,
      durationMs: source.lastDurationMs,
      message: source.lastRunMessage,
    }).catch(() => {});

    return {
      sourceId: String(source._id),
      name: source.name,
      platform: source.platform,
      status: 'success',
      fetched: rawJobs.length,
      matched: matchedCount,
      droppedCount,
      storedNew,
      updatedCount,
      closedCount,
      attribution: adapterRes.attribution || '',
    };
  } catch (err) {
    const classified = classifyDiscoveryError(err);
    const nextFailures = (source.consecutiveFailures || 0) + 1;
    const isAuthRate =
      classified.code === 'http_403' ||
      classified.code === 'http_429' ||
      classified.code === 'robots_disallowed';
    const disableThreshold = isAuthRate ? 2 : 5;

    source.lastRunAt = now;
    source.consecutiveFailures = nextFailures;
    source.lastErrorReason = classified.code;
    source.lastRunMessage = classified.message;
    source.lastDurationMs = Date.now() - startedAt;

    if (nextFailures >= disableThreshold) {
      source.enabled = false;
      source.lastRunStatus = 'disabled';
      source.autoDisabledAt = now;
      source.disabledReason = `Auto-disabled after ${nextFailures} consecutive failures (${classified.code}): ${classified.message}`;
    } else {
      source.lastRunStatus = 'error';
    }
    await source.save();

    const errHost = extractHostFromInput(source.companyIdentifier || '');
    if (errHost) {
      await recordComplianceHttpOutcome({
        host: errHost,
        platform: source.platform,
        companyIdentifier: source.companyIdentifier,
        statusCode: err?.httpStatus || 0,
        ok: false,
        errorCode: classified.code,
        errorMessage: classified.message,
      }).catch(() => {});
    }

    await DiscoveryEvent.create({
      userId,
      sourceId: source._id,
      platform: source.platform,
      sourceName: source.name,
      eventType: nextFailures >= disableThreshold ? 'source_disabled' : 'source_run',
      status: 'error',
      reasonCode: classified.code,
      message: classified.message,
      durationMs: source.lastDurationMs,
    }).catch(() => {});

    if (nextFailures >= disableThreshold) {
      try {
        const user = await User.findById(userId).lean();
        if (user) {
          const email = decryptField(user.emailEncrypted, userDek);
          await sendTransactionalEmail({
            to: email,
            subject: `JobPilot: Source disabled (${source.name})`,
            text: `Source "${source.name}" (${source.platform}) failed ${nextFailures} consecutive times and was auto-disabled.\nReason: ${classified.code} — ${classified.message}`,
            meta: { kind: 'source_disabled', sourceId: String(source._id) },
          }).catch(() => {});
        }
      } catch {
        // Ignore notification failures cleanly
      }
    }

    return {
      sourceId: String(source._id),
      name: source.name,
      platform: source.platform,
      status: 'error',
      errorCode: classified.code,
      error: classified.message,
      autoDisabled: nextFailures >= disableThreshold,
    };
  }
}

/**
 * Idempotent Mongo-locked batch discovery runner designed for Render Cron Jobs / GitHub Actions.
 */
export async function runScheduledDiscoveryBatch({
  timeBudgetMs = 20000,
  batchSize = 4,
  fetchImpl = safeFetch,
  rateLimitMs = DEFAULT_HOST_RATE_LIMIT_MS,
  sleepImpl,
} = {}) {
  const runId = crypto.randomBytes(8).toString('hex');
  const now = new Date();
  const lockLeaseMs = Math.max(60000, timeBudgetMs + 30000);

  const lockDoc = await DiscoveryRunState.findOneAndUpdate(
    {
      lockKey: 'global_discovery_cron',
      $or: [{ lockedUntil: null }, { lockedUntil: { $lt: now } }, { status: { $ne: 'running' } }],
    },
    {
      $set: {
        lockKey: 'global_discovery_cron',
        lockedByRunId: runId,
        lockedUntil: new Date(now.getTime() + lockLeaseMs),
        status: 'running',
        lastRunId: runId,
        lastStartedAt: now,
      },
    },
    { new: true, upsert: true }
  ).catch(() => null);

  if (!lockDoc || lockDoc.lockedByRunId !== runId) {
    return { skipped: true, reason: 'lock_active' };
  }

  const startedAt = Date.now();
  const minIntervalBySchedule = {
    hourly: 55 * 60 * 1000,
    every_6h: 5.5 * 60 * 60 * 1000,
    daily: 23 * 60 * 60 * 1000,
  };

  try {
    const dueSources = await Source.find({
      enabled: true,
      schedule: { $ne: 'manual' },
    })
      .sort({ userId: 1, _id: 1 })
      .lean();

    const nowMs = Date.now();
    const eligible = dueSources.filter((s) => {
      const interval = minIntervalBySchedule[s.schedule] ?? 23 * 60 * 60 * 1000;
      const last = s.lastRunAt ? new Date(s.lastRunAt).getTime() : 0;
      return nowMs - last >= interval;
    });

    let cursor = lockDoc.cursorSourceIndex || 0;
    if (cursor >= eligible.length) cursor = 0;

    const userContextCache = new Map();
    const summary = [];
    let pausedByBudget = false;

    while (cursor < eligible.length) {
      if (Date.now() - startedAt >= timeBudgetMs) {
        pausedByBudget = true;
        break;
      }

      const sliceIds = eligible.slice(cursor, cursor + batchSize);
      const batchDocs = await Source.find({ _id: { $in: sliceIds.map((x) => x._id) } });

      await Promise.allSettled(
        batchDocs.map(async (sourceDoc) => {
          const uid = String(sourceDoc.userId);
          if (!userContextCache.has(uid)) {
            const user = await User.findById(uid).select('+dataKeyCiphertext').lean();
            if (!user) return;
            const dek = decryptDataKey(user.dataKeyCiphertext);
            const [profileDoc, masterDoc, dealbreakers, roleProfile] = await Promise.all([
              Profile.findOne({ userId: uid }).lean(),
              Resume.findOne({ userId: uid, isMaster: true }).lean(),
              DealbreakerConfig.findOne({ userId: uid }).lean(),
              getOrGenerateRoleProfile({ userId: uid, userDek: dek, useAiSynonyms: false }),
            ]);
            const profile = decryptProfileDoc(profileDoc, dek) || {};
            const masterResume = decryptResumeDoc(masterDoc, dek);
            userContextCache.set(uid, {
              dek,
              profile,
              masterText: masterResume?.rawText || '',
              dealbreakers: dealbreakers || {},
              roleProfile,
            });
          }

          const ctx = userContextCache.get(uid);
          if (!ctx) return;

          const res = await runSingleSourceDiscovery({
            userId: uid,
            userDek: ctx.dek,
            source: sourceDoc,
            roleProfile: ctx.roleProfile,
            profile: ctx.profile,
            masterText: ctx.masterText,
            dealbreakers: ctx.dealbreakers,
            fetchImpl,
            rateLimitMs,
            sleepImpl,
            persistExcluded: true,
            now: new Date(),
          });
          summary.push({ userId: uid, ...res });
        })
      );

      cursor += sliceIds.length;
    }

    const nextCursor = pausedByBudget && cursor < eligible.length ? cursor : 0;
    await DiscoveryRun.create({
      startedAt: new Date(startedAt),
      finishedAt: new Date(),
      trigger: 'cron',
      status: pausedByBudget ? 'paused_budget' : summary.some((s) => s.status === 'error') ? 'partial' : 'completed',
      cursor: nextCursor,
      perSource: summary.map((s) => ({
        source: s.platform || s.name || 'unknown',
        requests: 1,
        jobsFound: s.fetched || 0,
        created: s.storedNew || 0,
        updated: s.updatedCount || 0,
        closed: s.closedCount || 0,
        errors: s.status === 'error' ? [{ code: s.errorCode || 'ERROR', message: s.error || '' }] : [],
      })),
      schemaVersion: 1,
    }).catch(() => {});

    await DiscoveryRunState.updateOne(
      { lockKey: 'global_discovery_cron', lockedByRunId: runId },
      {
        $set: {
          lockedUntil: null,
          cursorSourceIndex: nextCursor,
          status: pausedByBudget ? 'paused_budget' : 'completed',
          lastFinishedAt: new Date(),
          lastSummary: { processedSources: summary.length, pausedByBudget, totalDue: eligible.length },
        },
      }
    );

    return {
      skipped: false,
      runId,
      pausedByBudget,
      nextCursor,
      processedSources: summary.length,
      summary,
    };
  } catch (err) {
    await DiscoveryRunState.updateOne(
      { lockKey: 'global_discovery_cron', lockedByRunId: runId },
      { $set: { lockedUntil: null, status: 'error', lastFinishedAt: new Date() } }
    ).catch(() => {});
    throw err;
  }
}

/**
 * Debug "Why was this job filtered?" for a single URL.
 */
export async function debugJobUrlForUser({
  userId,
  userDek,
  url,
  fetchImpl = safeFetch,
  rateLimitMs = 0,
} = {}) {
  const stages = [];
  const rawUrl = String(url || '').trim();

  if (isForbiddenJobHost(rawUrl)) {
    stages.push({ stage: 'forbidden_domain', passed: false, detail: 'Site forbids automated crawling.' });
    return { kept: false, droppedAt: 'forbidden_domain', stages, job: null };
  }
  stages.push({ stage: 'forbidden_domain', passed: true, detail: 'Host is permitted.' });

  try {
    await validateOutboundUrl(rawUrl, { allowedHosts: [] });
    stages.push({ stage: 'ssrf_validation', passed: true, detail: 'HTTPS & public DNS verified.' });
  } catch (err) {
    stages.push({ stage: 'ssrf_validation', passed: false, detail: err.message });
    return { kept: false, droppedAt: 'ssrf_validation', stages, job: null };
  }

  try {
    const robots = await checkRobotsPolicy(rawUrl, { fetchImpl, allowedHosts: [], rateLimitMs });
    if (!robots.allowed) {
      stages.push({ stage: 'robots_txt', passed: false, detail: 'Path disallowed by robots.txt.' });
      return { kept: false, droppedAt: 'robots_txt', stages, job: null };
    }
    stages.push({ stage: 'robots_txt', passed: true, detail: 'Allowed by robots.txt.' });
  } catch (err) {
    stages.push({ stage: 'robots_txt', passed: false, detail: err.message });
    return { kept: false, droppedAt: 'robots_txt', stages, job: null };
  }

  let extractedRaw = [];
  const atsHit = parseAtsBoardFromUrl(rawUrl);
  try {
    if (atsHit && atsHit.platform !== 'rss' && atsHit.platform !== 'sitemap') {
      const res = await runAdapterDiscover(atsHit, { fetchImpl, rateLimitMs, useCache: false });
      const exact = res.jobs.find((j) => j.applyUrl === rawUrl || rawUrl.includes(j.sourceJobId || '__'));
      extractedRaw = exact ? [exact] : res.jobs.slice(0, 1);
    } else {
      const pageRes = await politeFetch(rawUrl, { fetchImpl, allowedHosts: [], rateLimitMs, useCache: false });
      const html = pageRes.text || '';
      extractedRaw = extractJsonLdJobPostings(html, rawUrl, 'debug_url');
      if (extractedRaw.length === 0) extractedRaw = extractMicrodataJobPostings(html, rawUrl, 'debug_url');
      if (extractedRaw.length === 0 && userId && userDek) {
        extractedRaw = await extractJobWithAiFallback({ html, url: rawUrl, userId, userDek, fetchImpl });
      }
      if (extractedRaw.length === 0) {
        const atsInHtml = detectAtsFromHtml(html, rawUrl);
        if (atsInHtml.length > 0) {
          stages.push({
            stage: 'extraction',
            passed: false,
            detail: `No direct JobPosting found on page, but detected ${atsInHtml[0].platform} board (${atsInHtml[0].companyIdentifier}).`,
          });
          return { kept: false, droppedAt: 'extraction', stages, job: null };
        }
      }
    }
  } catch (err) {
    stages.push({ stage: 'fetch_and_extract', passed: false, detail: err.message });
    return { kept: false, droppedAt: 'fetch_and_extract', stages, job: null };
  }

  if (extractedRaw.length === 0) {
    stages.push({ stage: 'extraction', passed: false, detail: 'No JobPosting structured data or readable job content found.' });
    return { kept: false, droppedAt: 'extraction', stages, job: null };
  }

  const normalized = extractedRaw[0].normalizedTitle ? extractedRaw[0] : normalizeRawJob(extractedRaw[0]);
  stages.push({ stage: 'extraction', passed: true, detail: `Extracted "${normalized.title}" at ${normalized.company}.` });

  const [roleProfile, masterDoc] = await Promise.all([
    getOrGenerateRoleProfile({ userId, userDek, useAiSynonyms: false }),
    Resume.findOne({ userId, isMaster: true }).lean(),
  ]);
  const masterResume = decryptResumeDoc(masterDoc, userDek);

  const hardCheck = evaluateHardFilters({ job: normalized, roleProfile });
  if (!hardCheck.passed) {
    stages.push({ stage: `hard_filter:${hardCheck.stage}`, passed: false, detail: hardCheck.reason });
    return {
      kept: false,
      droppedAt: hardCheck.stage,
      stages,
      job: {
        title: normalized.title,
        company: normalized.company,
        location: normalized.location,
        country: normalized.country,
        remoteType: normalized.remoteType,
      },
    };
  }
  stages.push({ stage: 'hard_filters', passed: true, detail: 'Passed all excluded companies, keywords, and country checks.' });

  const scored = scoreJobAgainstRoleProfile({
    job: normalized,
    roleProfile,
    masterResumeText: masterResume?.rawText || '',
  });
  stages.push({
    stage: 'scoring',
    passed: true,
    detail: `Score ${scored.matchScore}/100 (title ${scored.scoreBreakdown.title}/30, skills ${scored.scoreBreakdown.skills}/30, exp ${scored.scoreBreakdown.experience}/15, loc ${scored.scoreBreakdown.location}/10, salary ${scored.scoreBreakdown.salary}/5, fresh ${scored.scoreBreakdown.freshness}/10).`,
  });

  return {
    kept: true,
    droppedAt: null,
    stages,
    job: {
      ...normalized,
      matchScore: scored.matchScore,
      scoreBreakdown: scored.scoreBreakdown,
      whyMatched: scored.whyMatched,
      whatsMissing: scored.whatsMissing,
      qualityFlags: scored.qualityFlags,
    },
  };
}
