import zlib from 'node:zlib';
import express from 'express';
import mongoose from 'mongoose';
import { z } from 'zod';
import { env } from '../../config/env.js';
import { DiscoveredJob } from '../../models/DiscoveredJob.js';
import { DiscoveryEvent } from '../../models/DiscoveryEvent.js';
import { DiscoveryRun } from '../../models/DiscoveryRun.js';
import { DiscoveryUserRun } from '../../models/DiscoveryUserRun.js';
import { IngestError } from '../../models/IngestError.js';
import { Job } from '../../models/Job.js';
import { Application } from '../../models/Application.js';
import { PublicJob } from '../../models/PublicJob.js';
import { RawPayload } from '../../models/RawPayload.js';
import { Resume } from '../../models/Resume.js';
import { Profile } from '../../models/Profile.js';
import { DealbreakerConfig } from '../../models/DealbreakerConfig.js';
import { SavedSearch } from '../../models/SavedSearch.js';
import { Source, SOURCE_PLATFORMS } from '../../models/Source.js';
import { USER_JOB_STATUSES, UserJob } from '../../models/UserJob.js';
import { encryptJsonEnvelope } from '../../utils/encryption.js';
import {
  createOrLinkManualJob,
  getUserJobDetail,
  listUserInboxCursor,
  updateUserJobForUser,
} from '../../services/storage/userJobRepository.js';
import { requireAuth } from '../../middleware/auth.js';
import { validate } from '../../middleware/validate.js';
import { ApiError } from '../../utils/apiError.js';
import { asyncHandler, sendSuccess } from '../../utils/apiResponse.js';
import {
  decryptDiscoveredJobDoc,
  decryptJobDoc,
  decryptProfileDoc,
  decryptResumeDoc,
  encryptHistoryNote,
  encryptJobFields,
} from '../../services/fieldCrypto.js';
import {
  isFresherFriendlyJob,
  quickSearchPublicJobs,
  rescoreInboxForUser,
  runDiscoveryForUser,
  startUserDiscoveryRun,
} from '../../services/jobDiscovery.js';
import { AGGREGATOR_ATTRIBUTIONS, discoverFromAdapter } from '../../services/discovery/adapters.js';
import { Company } from '../../models/Company.js';
import { BUNDLED_300_COMPANIES } from '../../services/discovery/starterCompanies.js';
import { parseAtsBoardFromUrl } from '../../services/discovery/companyDiscovery.js';
import { debugJobUrlForUser, upsertNormalizedDiscoveredJob } from '../../services/discovery/engine.js';
import { extractJobWithAiFallback, extractJsonLdJobPostings, extractMicrodataJobPostings } from '../../services/discovery/extractors.js';
import { politeFetch } from '../../services/discovery/httpClient.js';
import { classifyJobLocationTier } from '../../services/discovery/locationEligibility.js';
import { STANDING_SCAM_NOTE } from '../../services/discovery/scamDetector.js';
import { evaluateHardFilters, scoreJobAgainstRoleProfile } from '../../services/discovery/matchingEngine.js';
import { normalizeRawJob } from '../../services/discovery/normalizer.js';
import { getOrGenerateRoleProfile } from '../../services/discovery/roleProfileService.js';
import { evaluateShouldIApply } from '../../services/applyVerdict.js';
import { createPostingSnapshot } from '../../services/postingSnapshot.js';
import { isForbiddenJobHost } from '../../utils/ssrf.js';

const canUseUserJobsModel = (method = 'findOne') =>
  mongoose.connection?.readyState === 1 || UserJob[method] !== mongoose.Model[method];
const router = express.Router();
router.use(requireAuth);

const runSchema = z.object({
  sourceIds: z
    .array(z.string().refine((v) => mongoose.isValidObjectId(v)))
    .max(50)
    .optional(),
  includeStarterPresets: z.boolean().optional().default(false),
  async: z.boolean().optional().default(false),
});

const quickSearchSchema = z.object({
  keywords: z.array(z.string().trim().min(1).max(80)).max(20).optional().default([]),
  locations: z.array(z.string().trim().min(1).max(80)).max(15).optional().default([]),
  platforms: z
    .array(
      z.enum([
        'remoteok',
        'remotive',
        'weworkremotely',
        'hn_hiring',
        'arbeitnow',
        'jobicy',
        'themuse',
        'himalayas',
        'workingnomads',
        'adzuna',
        'jooble',
      ])
    )
    .max(11)
    .optional()
    .default([
      'arbeitnow',
      'himalayas',
      'jobicy',
      'themuse',
      'workingnomads',
      'remotive',
      'remoteok',
      'weworkremotely',
      'hn_hiring',
    ]),
  atsPlatform: z
    .union([
      z.literal(''),
      z.enum(['greenhouse', 'lever', 'ashby', 'workable', 'smartrecruiters', 'recruitee', 'teamtailor', 'personio']),
    ])
    .optional()
    .default(''),
  companySlug: z.string().trim().max(200).optional().default(''),
  workMode: z.enum(['all', 'remote', 'wfo', 'hybrid']).optional().default('all'),
  jobType: z.enum(['all', 'full_time', 'internship', 'contract']).optional().default('all'),
  region: z.enum(['all', 'india', 'worldwide', 'other_countries']).optional().default('all'),
  includeGlobalStarterBoards: z.boolean().optional().default(false),
  includeExcluded: z.boolean().optional().default(false),
  matchProfile: z.boolean().optional().default(true),
  minMatchScore: z.coerce.number().min(0).max(100).optional().default(0),
});

const idParamSchema = z.object({
  id: z.string().refine((v) => mongoose.isValidObjectId(v), {
    message: 'Invalid discovered job ID',
  }),
});

const bulkInboxSchema = z.object({
  ids: z
    .array(z.string().refine((v) => mongoose.isValidObjectId(v)))
    .min(1)
    .max(50),
  action: z.enum(['save', 'dismiss']),
});

const debugUrlSchema = z.object({
  url: z.string().trim().min(5).max(1000),
});

const captureSchema = z.object({
  url: z.string().trim().max(1000).optional().default(''),
  company: z.string().trim().max(160).optional().default(''),
  title: z.string().trim().max(200).optional().default(''),
  location: z.string().trim().max(200).optional().default(''),
  salaryRangeText: z.string().trim().max(160).optional().default(''),
  jdText: z.string().max(100000).optional().default(''),
  saveToInbox: z.boolean().optional().default(true),
});

const savedSearchSchema = z.object({
  name: z.string().trim().min(1).max(120),
  keywords: z.array(z.string().trim().min(1).max(80)).max(20).optional().default([]),
  locations: z.array(z.string().trim().min(1).max(80)).max(15).optional().default([]),
  platforms: z.array(z.string().trim()).max(15).optional().default([]),
  remoteType: z.enum(['all', 'remote', 'hybrid', 'onsite']).optional().default('all'),
  jobType: z.enum(['all', 'full_time', 'internship', 'contract']).optional().default('all'),
  region: z.enum(['all', 'india', 'worldwide', 'other_countries']).optional().default('all'),
  minScore: z.coerce.number().min(0).max(100).optional().default(20),
  notifyOnMatch: z.boolean().optional().default(true),
});

async function saveDiscoveredDocToTracker({ doc, userId, userDek }) {
  const decoded = decryptDiscoveredJobDoc(doc.toObject ? doc.toObject() : doc, userDek);

  if (doc.savedJobId) {
    const existing = await Job.findOne({ _id: doc.savedJobId, userId }).lean();
    if (existing) {
      return {
        job: decryptJobDoc(existing, userDek),
        discoveredJob: decoded,
        alreadyExisted: true,
      };
    }
  }

  const encrypted = encryptJobFields(
    {
      link: decoded.applyUrl || decoded.link,
      location: decoded.location,
      jdText: decoded.description,
      notes: `Imported from ${decoded.platform} inbox (${decoded.verdict}: ${decoded.verdictReasons.join('; ')})`,
    },
    userDek
  );

  const job = await Job.create({
    userId,
    company: decoded.company,
    title: decoded.title,
    source: decoded.platform,
    status: 'Saved',
    matchScore: decoded.matchScore,
    postedDate: decoded.postedDate,
    salaryRangeText: decoded.salaryRangeText,
    canonicalUrlHash: decoded.canonicalUrlHash,
    jdFingerprint: decoded.jdFingerprint,
    ...encrypted,
  });

  await Application.create({
    userId,
    jobId: job._id,
    currentStatus: 'Saved',
    history: [
      {
        fromStatus: null,
        toStatus: 'Saved',
        noteEncrypted: encryptHistoryNote(`Saved from ${decoded.platform} Jobs Inbox`, userDek),
        source: 'manual',
        changedAt: new Date(),
      },
    ],
  });

  await createPostingSnapshot({
    userId,
    jobId: job._id,
    company: decoded.company,
    title: decoded.title,
    link: decoded.applyUrl || decoded.link,
    jdText: decoded.description,
    postedDate: decoded.postedDate,
    trigger: 'saved',
    dek: userDek,
  });

  doc.status = 'saved';
  doc.savedJobId = job._id;
  await doc.save();

  return {
    job: decryptJobDoc(job.toObject(), userDek),
    discoveredJob: decryptDiscoveredJobDoc(doc.toObject(), userDek),
    alreadyExisted: false,
  };
}

router.post(
  '/quick-search',
  validate({ body: quickSearchSchema }),
  asyncHandler(async (req, res) => {
    const data = await quickSearchPublicJobs({
      userId: req.user.id,
      userDek: req.userDek,
      ...req.body,
    });
    return sendSuccess(res, data);
  })
);

router.post(
  '/run',
  validate({ body: runSchema }),
  asyncHandler(async (req, res) => {
    if (req.body.async) {
      const started = await startUserDiscoveryRun({
        userId: req.user.id,
        sourceIds: req.body.sourceIds,
        includeStarterPresets: req.body.includeStarterPresets,
        trigger: 'manual',
        background: true,
      });
      return sendSuccess(res, { run: started.run, results: [] }, 202);
    }
    const results = await runDiscoveryForUser({
      userId: req.user.id,
      sourceIds: req.body.sourceIds,
      includeStarterPresets: req.body.includeStarterPresets,
    });
    return sendSuccess(res, { results });
  })
);

router.post(
  '/rescore',
  asyncHandler(async (req, res) => {
    const summary = await rescoreInboxForUser({
      userId: req.user.id,
      userDek: req.userDek,
    });
    return sendSuccess(res, summary);
  })
);

export async function handleDiscoveryInboxQuery(req, res) {
  const statusParam = req.query.status;
  const platformParam = String(req.query.platform || '').trim();
  const workModeParam = String(req.query.workMode || '').trim();
  const remoteTypeParam = String(req.query.remoteType || '').trim();
  const cityParam = String(req.query.city || '').trim().toLowerCase();
  const stateParam = String(req.query.state || '').trim();
  const countryParam = String(req.query.country || '').trim();
  const tierParam = String(req.query.tier || 'all').trim().toLowerCase();
  const includeExcluded = req.query.includeExcluded === 'true' || req.query.includeExcluded === '1';
  const postedWithinParam = String(req.query.postedWithin || '').trim();
  const lifecycleParam = String(req.query.lifecycleStatus || 'open').trim();
  const jobTypeParam = String(req.query.jobType || '').trim();
  const regionParam = String(req.query.region || '').trim();
  const sectorParam = String(req.query.sector || 'all').trim().toLowerCase();
  const searchQuery = String(req.query.q || '').trim().toLowerCase();
  const minScoreNum = Number(req.query.minScore || 0);
  const minScore = Number.isFinite(minScoreNum) ? Math.max(0, Math.min(100, minScoreNum)) : 0;
  const fresherOnly = req.query.fresher === 'true' || req.query.fresher === '1';
  const hasSalary = req.query.hasSalary === 'true' || req.query.hasSalary === '1';
  const includeScam = req.query.includeScam === 'true' || req.query.includeScam === '1';
  const sortMode =
    req.query.sort === 'recent' || req.query.sort === 'date'
      ? 'recent'
      : req.query.sort === 'match'
        ? 'match'
        : 'priority';
  const pageNum = Math.max(1, Number(req.query.page || 1) || 1);
  const cursorScore = req.query.cursorScore !== undefined ? Number(req.query.cursorScore) : null;
  const cursorId = req.query.cursorId ? String(req.query.cursorId) : null;
  const pageLimit = Math.max(1, Math.min(100, Number(req.query.limit || 40)));

  const userJobCount = canUseUserJobsModel('countDocuments')
    ? await UserJob.countDocuments({ userId: req.user.id }).catch(() => 0)
    : 0;

  if (userJobCount > 0) {
    const mappedStatus =
      !statusParam || statusParam === 'new'
        ? 'new'
        : statusParam === 'applied'
          ? 'applied'
          : statusParam === 'saved'
            ? null
            : statusParam === 'dismissed'
              ? 'dismissed'
              : 'all';
    const mappedStatuses =
      statusParam === 'saved' ? ['saved', 'interview', 'offer', 'rejected'] : null;

    const mappedCountry =
      countryParam || (regionParam === 'india' ? 'IN' : regionParam === 'worldwide' ? 'WORLDWIDE' : '');

    const [cursorRes, latestUserRun, latestSourceRun] = await Promise.all([
      listUserInboxCursor({
        userId: req.user.id,
        userDek: req.userDek,
        status: mappedStatus,
        statuses: mappedStatuses,
        minScore,
        tier: tierParam,
        includeExcluded,
        remoteType: remoteTypeParam || (workModeParam === 'wfo' ? 'onsite' : workModeParam),
        country: mappedCountry,
        city: cityParam,
        state: stateParam,
        platform: platformParam && platformParam !== 'all' ? platformParam : '',
        jobType: jobTypeParam && jobTypeParam !== 'all' ? jobTypeParam : '',
        fresherFriendly: fresherOnly,
        hasSalary,
        sector: ['government', 'private'].includes(sectorParam) ? sectorParam : 'all',
        includeScam,
        postedWithin: postedWithinParam && postedWithinParam !== 'all' ? postedWithinParam : '',
        jobStatus: lifecycleParam === 'all' ? 'all' : lifecycleParam === 'closed' ? 'closed' : 'open',
        search: searchQuery,
        sortMode,
        cursorScore,
        cursorId,
        page: pageNum,
        limit: pageLimit,
      }),
      DiscoveryUserRun.findOne({ userId: req.user.id }).sort({ startedAt: -1 }).lean().catch(() => null),
      Source.findOne({ userId: req.user.id, lastRunAt: { $ne: null } })
        .sort({ lastRunAt: -1 })
        .select('lastRunAt')
        .lean()
        .catch(() => null),
    ]);

    const tierLabelMap = {
      1: 'Tier 1 · India',
      2: 'Tier 2 · Worldwide/APAC',
      3: 'Tier 3 · Timezone',
      4: 'Excluded',
    };

    let listJobs = cursorRes.items
      .map((item) => {
        const j = item.job;
        if (!j) return null;
        const primarySource = String(j.sourceNames?.[0] || item.source || 'manual').split(':')[0];
        const locNames = (j.locations || [])
          .map((l) => [l.city, l.state, l.country].filter(Boolean).join(', '))
          .filter(Boolean);
        const locText = locNames.join(' · ') || (j.remoteType === 'remote' ? 'Remote' : '');
        const isIndia = (j.locations || []).some((l) => l.country === 'IN') || item.locationTier === 1;
        const regionVal = isIndia ? 'india' : j.remoteType === 'remote' ? 'worldwide' : 'other_countries';
        const workModeVal = j.remoteType === 'onsite' ? 'wfo' : j.remoteType || 'unknown';
        const jobTypeVal =
          j.employmentType === 'internship'
            ? 'internship'
            : j.employmentType === 'contract'
              ? 'contract'
              : 'full_time';

        if (regionParam === 'other_countries' && regionVal !== 'other_countries') return null;

        const verdictCap = item.verdict === 'yes' ? 'Yes' : item.verdict === 'no' ? 'No' : 'Maybe';
        return {
          _id: item._id,
          userJobId: item._id,
          jobId: item.jobId,
          title: j.title,
          normalizedTitle: j.normalizedTitle,
          company: j.company,
          companyDomain: j.companyDomain || '',
          platform: primarySource,
          sourceNames: Array.from(new Set((j.sourceNames || []).map((s) => String(s).split(':')[0]))),
          sourceCount: j.sourceCount || 1,
          location: locText,
          locations: j.locations,
          remoteType: j.remoteType,
          workMode: workModeVal,
          jobType: jobTypeVal,
          region: regionVal,
          locationTier: item.locationTier ?? 2,
          tierLabel: tierLabelMap[item.locationTier ?? 2] || 'Tier 2 · Worldwide/APAC',
          preferredCityRank: item.preferredCityRank ?? 500,
          eligibilityStatus: item.eligibilityStatus || 'eligible',
          eligibilityReason: item.eligibilityReason || j.eligibility?.reasonPhrase || '',
          timezoneRequirement: item.timezoneRequirement || j.eligibility?.timezoneRange?.raw || '',
          eligibility: j.eligibility || null,
          indiaMeta: j.indiaMeta || null,
          govtDetails: j.govtDetails || null,
          scam: j.scam || { isFlagged: false, riskScore: 0, reasons: [], reportedCount: 0 },
          scamFlagged: Boolean(item.scamFlagged || j.scam?.isFlagged),
          scamUnhidden: Boolean(item.scamUnhidden),
          fresherFriendly: Boolean(item.fresherFriendly || j.indiaMeta?.fresherFriendly),
          isGovernment: Boolean(item.isGovernment || j.govtDetails?.isGovernment),
          hasSalary: Boolean(item.hasSalary || j.salary?.min != null || j.salary?.max != null),
          isNewUnseen: Boolean(item.isNewUnseen),
          seenAt: item.seenAt || null,
          salary: j.salary,
          salaryRangeText:
            j.salary?.rawText ||
            (j.salary?.min || j.salary?.max
              ? `${j.salary.currency || ''} ${j.salary.min || ''} - ${j.salary.max || ''}`.trim()
              : ''),
          seniority: j.seniority,
          employmentType: j.employmentType,
          skills: j.skills || [],
          applyUrl: j.applyUrl || '',
          link: j.applyUrl || '',
          postedDate: j.postedAt || null,
          lifecycleStatus: j.status || 'open',
          status:
            item.status === 'new' || item.status === 'dismissed' || item.status === 'applied'
              ? item.status
              : 'saved',
          userStatus: item.status,
          matchScore: item.matchScore ?? 0,
          scoreBreakdown: item.scoreBreakdown || null,
          whyMatched: item.whyMatched || [],
          whatsMissing: item.whatsMissing || [],
          verdict: verdictCap,
          qualityFlags: [],
          attribution: AGGREGATOR_ATTRIBUTIONS[primarySource]?.attributionText || '',
          discoveredAt: item.statusUpdatedAt || j.postedAt || new Date(),
          description: '',
        };
      })
      .filter(Boolean);

    if (fresherOnly) {
      listJobs = listJobs.filter((row) => isFresherFriendlyJob(row));
    }

    const lastUpdatedAt =
      latestUserRun?.finishedAt ||
      latestUserRun?.startedAt ||
      latestSourceRun?.lastRunAt ||
      listJobs[0]?.discoveredAt ||
      null;

    return sendSuccess(res, {
      jobs: listJobs,
      hasMore: cursorRes.hasMore,
      nextCursor: cursorRes.nextCursor,
      page: cursorRes.page,
      limit: cursorRes.limit,
      totalPages: cursorRes.totalPages,
      tierCounts: cursorRes.tierCounts,
      scamCount: cursorRes.scamCount ?? 0,
      standingScamNote: STANDING_SCAM_NOTE,
      lastUpdatedAt,
      newSinceLastVisitCount: cursorRes.newSinceLastVisitCount ?? 0,
      platformCounts: listJobs.reduce((acc, row) => {
        acc[row.platform] = (acc[row.platform] || 0) + 1;
        return acc;
      }, {}),
      regionCounts: listJobs.reduce((acc, row) => {
        acc[row.region] = (acc[row.region] || 0) + 1;
        return acc;
      }, {}),
      workModeCounts: listJobs.reduce((acc, row) => {
        acc[row.workMode] = (acc[row.workMode] || 0) + 1;
        return acc;
      }, {}),
      jobTypeCounts: listJobs.reduce((acc, row) => {
        acc[row.jobType] = (acc[row.jobType] || 0) + 1;
        return acc;
      }, {}),
      totalCount: cursorRes.totalCount ?? userJobCount,
      relevantCount: listJobs.filter((j) => j.matchScore >= 20).length,
    });
  }

  const filter = { userId: req.user.id };
  if (!statusParam || statusParam === 'new') {
    filter.status = 'new';
  } else if (['saved', 'dismissed'].includes(statusParam)) {
    filter.status = statusParam;
  }
  if (lifecycleParam === 'open') {
    filter.lifecycleStatus = { $ne: 'closed' };
  } else if (lifecycleParam === 'closed') {
    filter.lifecycleStatus = 'closed';
  }

  if (mongoose.connection?.readyState === 1 && env.nodeEnv !== 'test') {
    const hasLegacyScoring = await DiscoveredJob.findOne({
      userId: req.user.id,
      status: 'new',
      scoringVersion: { $ne: 2 },
    })
      .select('_id')
      .lean()
      .catch(() => null);
    if (hasLegacyScoring) {
      await rescoreInboxForUser({ userId: req.user.id, userDek: req.userDek }).catch(() => {});
    }
  }

  const aggMatch = {
    ...filter,
    userId: mongoose.isValidObjectId(req.user.id)
      ? new mongoose.Types.ObjectId(String(req.user.id))
      : req.user.id,
  };

  const [facetRes] = await DiscoveredJob.aggregate([
    { $match: aggMatch },
    {
      $facet: {
        byPlatform: [{ $group: { _id: '$platform', count: { $sum: 1 } } }],
        byRegion: [{ $group: { _id: '$region', count: { $sum: 1 } } }],
        byWorkMode: [{ $group: { _id: '$workMode', count: { $sum: 1 } } }],
        byJobType: [{ $group: { _id: '$jobType', count: { $sum: 1 } } }],
        relevantCount: [{ $match: { matchScore: { $gte: 20 } } }, { $count: 'count' }],
      },
    },
  ]);

  const toCountMap = (rows = []) => {
    const out = {};
    for (const row of rows) {
      if (row?._id) out[row._id] = row.count;
    }
    return out;
  };

  const platformCounts = toCountMap(facetRes?.byPlatform);
  const regionCounts = toCountMap(facetRes?.byRegion);
  const workModeCounts = toCountMap(facetRes?.byWorkMode);
  const jobTypeCounts = toCountMap(facetRes?.byJobType);
  const totalCount = Object.values(platformCounts).reduce((s, n) => s + n, 0);
  const relevantCount = facetRes?.relevantCount?.[0]?.count ?? null;

  const activePlatform =
    platformParam && platformParam !== 'all' && SOURCE_PLATFORMS.includes(platformParam)
      ? platformParam
      : '';
  const activeWorkMode = ['remote', 'wfo', 'hybrid'].includes(workModeParam)
    ? workModeParam
    : remoteTypeParam === 'remote'
      ? 'remote'
      : remoteTypeParam === 'hybrid'
        ? 'hybrid'
        : remoteTypeParam === 'onsite'
          ? 'wfo'
          : '';
  const activeJobType = ['full_time', 'internship', 'contract'].includes(jobTypeParam)
    ? jobTypeParam
    : '';
  const activeRegion = ['india', 'worldwide', 'other_countries'].includes(regionParam)
    ? regionParam
    : '';

  const postedCutoffHours =
    postedWithinParam === '24h'
      ? 24
      : postedWithinParam === '3d'
        ? 72
        : postedWithinParam === '7d'
          ? 168
          : 0;
  const postedCutoffDate =
    postedCutoffHours > 0 ? new Date(Date.now() - postedCutoffHours * 3600 * 1000) : null;

  const andClauses = [];
  if (postedCutoffDate) {
    andClauses.push({
      $or: [
        { postedDate: { $gte: postedCutoffDate } },
        { postedDate: null, discoveredAt: { $gte: postedCutoffDate } },
      ],
    });
  }
  if (activeWorkMode) {
    andClauses.push({
      $or: [
        { workMode: activeWorkMode },
        { workMode: { $exists: false } },
        { workMode: 'unknown' },
      ],
    });
  }
  if (activeJobType) {
    andClauses.push({
      $or: [{ jobType: activeJobType }, { jobType: { $exists: false } }],
    });
  }
  if (activeRegion) {
    andClauses.push({
      $or: [{ region: activeRegion }, { region: { $exists: false } }],
    });
  }

  const queryFilter = {
    ...filter,
    ...(activePlatform ? { platform: activePlatform } : {}),
    ...(minScore > 0 ? { matchScore: { $gte: minScore } } : {}),
    ...(andClauses.length > 0 ? { $and: andClauses } : {}),
  };

  const hasTaxonomyFilter = Boolean(
    activeWorkMode || activeJobType || activeRegion || cityParam || postedCutoffDate
  );
  const hasPostFilter = Boolean(searchQuery || fresherOnly || hasTaxonomyFilter);
  const mongoSort =
    sortMode === 'recent'
      ? { postedDate: -1, discoveredAt: -1 }
      : { matchScore: -1, discoveredAt: -1 };
  const fetchLimit = hasPostFilter ? 600 : 350;

  const docs = await DiscoveredJob.find(queryFilter)
    .sort(mongoSort)
    .limit(fetchLimit)
    .lean();

  const backfillOps = [];
  const platformSelectedCounts = new Map();
  const jobs = [];
  const platformsPresent = Object.keys(platformCounts);
  const capPerPlatform = !activePlatform && !searchQuery && platformsPresent.length > 3 ? 45 : 200;
  const tierCounts = { tier1: 0, tier2: 0, tier3: 0, excluded: 0 };

  for (const d of docs) {
    const dec = decryptDiscoveredJobDoc(d, req.userDek);
    if (!d.region || !d.workMode || d.workMode === 'unknown' || !d.jobType) {
      backfillOps.push({
        updateOne: {
          filter: { _id: d._id, userId: req.user.id },
          update: {
            $set: {
              workMode: dec.workMode,
              jobType: dec.jobType,
              region: dec.region,
            },
          },
        },
      });
    }
    if (activeWorkMode && dec.workMode !== activeWorkMode) continue;
    if (activeJobType && dec.jobType !== activeJobType) continue;
    if (activeRegion && dec.region !== activeRegion) continue;
    if (cityParam && !String(dec.location || '').toLowerCase().includes(cityParam)) continue;
    if (fresherOnly && !isFresherFriendlyJob(dec)) continue;
    if (searchQuery) {
      const hay = `${dec.title} ${dec.company} ${dec.location} ${dec.platform} ${dec.description}`.toLowerCase();
      const terms = searchQuery.split(/[\s,]+/).filter(Boolean);
      if (!terms.every((term) => hay.includes(term))) continue;
    }

    const locClass = classifyJobLocationTier({ job: dec });
    if (locClass.locationTier === 1) tierCounts.tier1 += 1;
    else if (locClass.locationTier === 2) tierCounts.tier2 += 1;
    else if (locClass.locationTier === 3) tierCounts.tier3 += 1;
    else tierCounts.excluded += 1;

    if (tierParam === '1' && locClass.locationTier !== 1) continue;
    if (tierParam === '2' && locClass.locationTier !== 2) continue;
    if (tierParam === '3' && locClass.locationTier !== 3) continue;
    if ((tierParam === 'excluded' || tierParam === '4') && locClass.locationTier !== 4) continue;
    if (tierParam === 'all' && !includeExcluded && locClass.locationTier === 4) continue;

    dec.locationTier = locClass.locationTier;
    dec.tierLabel = locClass.tierLabel;
    dec.preferredCityRank = locClass.preferredCityRank;
    dec.eligibilityStatus = locClass.eligibilityStatus;
    dec.eligibilityReason = locClass.eligibilityReason;
    dec.timezoneRequirement = locClass.timezoneRequirement;
    dec.isNewUnseen = true;
    dec.attribution = AGGREGATOR_ATTRIBUTIONS[dec.platform]?.attributionText || '';
    const pf = dec.platform || 'other';
    const pfUsed = platformSelectedCounts.get(pf) || 0;
    if (pfUsed >= capPerPlatform) continue;
    platformSelectedCounts.set(pf, pfUsed + 1);
    jobs.push(dec);
    if (jobs.length >= 200) break;
  }

  jobs.sort((a, b) => {
    if (sortMode === 'priority') {
      const tierDiff = (a.locationTier || 2) - (b.locationTier || 2);
      if (tierDiff !== 0) return tierDiff;
      const cityDiff = (a.preferredCityRank ?? 500) - (b.preferredCityRank ?? 500);
      if (cityDiff !== 0) return cityDiff;
    }
    if (sortMode === 'recent') {
      const aTime = a.postedDate ? new Date(a.postedDate).getTime() : new Date(a.discoveredAt || 0).getTime();
      const bTime = b.postedDate ? new Date(b.postedDate).getTime() : new Date(b.discoveredAt || 0).getTime();
      return bTime - aTime;
    }
    const scoreDiff = (b.matchScore ?? 0) - (a.matchScore ?? 0);
    if (scoreDiff !== 0) return scoreDiff;
    const aTime = a.postedDate ? new Date(a.postedDate).getTime() : new Date(a.discoveredAt || 0).getTime();
    const bTime = b.postedDate ? new Date(b.postedDate).getTime() : new Date(b.discoveredAt || 0).getTime();
    return bTime - aTime;
  });

  if (backfillOps.length > 0) {
    DiscoveredJob.bulkWrite(backfillOps, { ordered: false }).catch(() => {});
  }

  const startIdx = (pageNum - 1) * pageLimit;
  const paginated = jobs.slice(startIdx, startIdx + pageLimit);

  return sendSuccess(res, {
    jobs: paginated,
    hasMore: startIdx + paginated.length < jobs.length,
    nextCursor: null,
    page: pageNum,
    limit: pageLimit,
    totalPages: Math.max(1, Math.ceil(jobs.length / pageLimit)),
    tierCounts,
    lastUpdatedAt: docs[0]?.discoveredAt || null,
    newSinceLastVisitCount: statusParam === 'new' || !statusParam ? jobs.length : 0,
    platformCounts,
    regionCounts,
    workModeCounts,
    jobTypeCounts,
    totalCount,
    relevantCount,
  });
}

router.get('/inbox', asyncHandler(handleDiscoveryInboxQuery));

router.post(
  '/inbox/bulk',
  validate({ body: bulkInboxSchema }),
  asyncHandler(async (req, res) => {
    const { ids, action } = req.body;
    const now = new Date();
    if (action === 'dismiss') {
      const [ujRes, legacyRes] = await Promise.all([
        canUseUserJobsModel('updateMany')
          ? UserJob.updateMany(
              { _id: { $in: ids }, userId: req.user.id },
              { $set: { status: 'dismissed', statusUpdatedAt: now } }
            )
          : { modifiedCount: 0 },
        DiscoveredJob.updateMany(
          { _id: { $in: ids }, userId: req.user.id },
          { $set: { status: 'dismissed' } }
        ),
      ]);
      return sendSuccess(res, {
        action: 'dismiss',
        affectedCount: (ujRes.modifiedCount ?? 0) + (legacyRes.modifiedCount ?? 0),
      });
    }

    const savedJobs = [];
    for (const rawId of ids.slice(0, 25)) {
      const uj = canUseUserJobsModel('findOne')
        ? await UserJob.findOne({ _id: rawId, userId: req.user.id })
        : null;
      if (uj) {
        const updatedDetail = await updateUserJobForUser({
          userId: req.user.id,
          userDek: req.userDek,
          userJobId: uj._id,
          updates: { status: 'saved', captureSnapshot: true },
          now,
        });
        savedJobs.push(updatedDetail);
        continue;
      }
      const doc = await DiscoveredJob.findOne({ _id: rawId, userId: req.user.id });
      if (doc) {
        const saved = await saveDiscoveredDocToTracker({
          doc,
          userId: req.user.id,
          userDek: req.userDek,
        });
        savedJobs.push(saved.job);
      }
    }
    return sendSuccess(res, {
      action: 'save',
      affectedCount: savedJobs.length,
      jobs: savedJobs,
    });
  })
);

router.get(
  '/inbox/:id',
  validate({ params: idParamSchema }),
  asyncHandler(async (req, res) => {
    const uj = canUseUserJobsModel('findOne')
      ? await UserJob.findOne({ _id: req.params.id, userId: req.user.id }).lean()
      : null;
    if (uj) {
      if (!uj.seenAt) {
        await UserJob.updateOne(
          { _id: uj._id, userId: req.user.id, seenAt: null },
          { $set: { seenAt: new Date() } }
        ).catch(() => {});
      }
      const detail = await getUserJobDetail({
        userId: req.user.id,
        userDek: req.userDek,
        userJobId: req.params.id,
      });
      return sendSuccess(res, { userJob: detail });
    }
    const legacy = await DiscoveredJob.findOne({ _id: req.params.id, userId: req.user.id }).lean();
    if (!legacy) throw ApiError.notFound('Discovered job not found.');
    return sendSuccess(res, { userJob: decryptDiscoveredJobDoc(legacy, req.userDek) });
  })
);

router.post(
  '/inbox/:id/seen',
  validate({ params: idParamSchema }),
  asyncHandler(async (req, res) => {
    const now = new Date();
    const updated = canUseUserJobsModel('findOneAndUpdate')
      ? await UserJob.findOneAndUpdate(
          { _id: req.params.id, userId: req.user.id },
          { $set: { seenAt: now } },
          { new: true }
        ).lean()
      : null;
    if (!updated) throw ApiError.notFound('Discovered job not found.');
    return sendSuccess(res, { seenAt: updated.seenAt, _id: updated._id });
  })
);

router.post(
  '/inbox/:id/status',
  validate({
    params: idParamSchema,
    body: z.object({
      status: z.enum(['new', 'saved', 'applied', 'dismissed']),
    }),
  }),
  asyncHandler(async (req, res) => {
    const nextStatus = req.body.status;
    const now = new Date();
    const uj = canUseUserJobsModel('findOne')
      ? await UserJob.findOne({ _id: req.params.id, userId: req.user.id })
      : null;
    if (uj) {
      const detail = await updateUserJobForUser({
        userId: req.user.id,
        userDek: req.userDek,
        userJobId: uj._id,
        updates: {
          status: nextStatus,
          captureSnapshot: nextStatus === 'saved' || nextStatus === 'applied',
        },
        now,
      });
      if (!uj.seenAt) {
        await UserJob.updateOne(
          { _id: uj._id, userId: req.user.id },
          { $set: { seenAt: now } }
        ).catch(() => {});
      }
      if ((nextStatus === 'saved' || nextStatus === 'applied') && detail.job) {
        const trackerTargetStatus = nextStatus === 'applied' ? 'Applied' : 'Saved';
        if (uj.trackerJobId) {
          await Job.updateOne(
            { _id: uj.trackerJobId, userId: req.user.id },
            {
              $set: {
                status: trackerTargetStatus,
                ...(nextStatus === 'applied' ? { appliedDate: now } : {}),
              },
            }
          ).catch(() => {});
        } else {
          const encrypted = encryptJobFields(
            {
              link: detail.job.applyUrl || '',
              location: (detail.job.locations || []).map((l) => l.city || l.country).filter(Boolean).join(', '),
              jdText: detail.job.descriptionText || '',
              notes: `${trackerTargetStatus} from ${detail.source || 'discovery'} (${detail.matchScore}%)`,
            },
            req.userDek
          );
          const createdTracker = await Job.create({
            userId: req.user.id,
            company: detail.job.company,
            title: detail.job.title,
            source: detail.source || 'discovery',
            status: trackerTargetStatus,
            matchScore: detail.matchScore,
            postedDate: detail.job.postedAt || null,
            appliedDate: nextStatus === 'applied' ? now : null,
            ...encrypted,
          });
          await UserJob.updateOne(
            { _id: uj._id, userId: req.user.id },
            { $set: { trackerJobId: createdTracker._id } }
          ).catch(() => {});
        }
      }
      return sendSuccess(res, { userJob: { ...detail, seenAt: now } });
    }

    const legacy = await DiscoveredJob.findOneAndUpdate(
      { _id: req.params.id, userId: req.user.id },
      { $set: { status: nextStatus === 'applied' ? 'saved' : nextStatus } },
      { new: true }
    ).lean();
    if (!legacy) throw ApiError.notFound('Discovered job not found.');
    return sendSuccess(res, { discoveredJob: decryptDiscoveredJobDoc(legacy, req.userDek) });
  })
);

router.post(
  '/inbox/:id/unhide-scam',
  validate({ params: idParamSchema }),
  asyncHandler(async (req, res) => {
    const updated = canUseUserJobsModel('findOneAndUpdate')
      ? await UserJob.findOneAndUpdate(
          { _id: req.params.id, userId: req.user.id },
          { $set: { scamUnhidden: true } },
          { new: true }
        ).lean()
      : null;
    if (!updated) throw ApiError.notFound('Discovered job not found.');
    return sendSuccess(res, { userJob: updated });
  })
);

router.post(
  '/inbox/:id/report-scam',
  validate({
    params: idParamSchema,
    body: z.object({ reason: z.string().trim().max(240).optional().default('Reported as scam by user') }),
  }),
  asyncHandler(async (req, res) => {
    const uj = canUseUserJobsModel('findOne')
      ? await UserJob.findOne({ _id: req.params.id, userId: req.user.id })
      : null;
    if (!uj) throw ApiError.notFound('Discovered job not found.');

    uj.scamFlagged = true;
    uj.scamUnhidden = false;
    uj.status = 'dismissed';
    uj.statusUpdatedAt = new Date();
    await uj.save();

    if (uj.jobId) {
      await PublicJob.updateOne(
        { _id: uj.jobId },
        {
          $set: { 'scam.isFlagged': true },
          $inc: { 'scam.reportedCount': 1 },
          $addToSet: { 'scam.reasons': req.body.reason },
        }
      ).catch(() => {});
    }

    return sendSuccess(res, {
      reported: true,
      standingNote: STANDING_SCAM_NOTE,
      userJobId: uj._id,
    });
  })
);

router.patch(
  '/inbox/:id',
  validate({
    params: idParamSchema,
    body: z.object({
      status: z.enum(USER_JOB_STATUSES).optional(),
      notes: z.string().max(20000).optional(),
      resumeNote: z.string().max(4000).optional(),
      followUpAt: z.union([z.null(), z.literal(''), z.coerce.date()]).optional(),
      tags: z.array(z.string().trim().max(40)).max(20).optional(),
      appliedAnswers: z.array(z.any()).max(50).optional(),
      contactNotes: z.string().max(10000).optional(),
      eventNote: z.string().max(400).optional(),
    }),
  }),
  asyncHandler(async (req, res) => {
    const detail = await updateUserJobForUser({
      userId: req.user.id,
      userDek: req.userDek,
      userJobId: req.params.id,
      updates: req.body,
    });
    return sendSuccess(res, { userJob: detail });
  })
);

router.post(
  '/inbox/:id/save',
  validate({ params: idParamSchema }),
  asyncHandler(async (req, res) => {
    const uj = canUseUserJobsModel('findOne')
      ? await UserJob.findOne({ _id: req.params.id, userId: req.user.id })
      : null;
    if (uj) {
      const detail = await updateUserJobForUser({
        userId: req.user.id,
        userDek: req.userDek,
        userJobId: uj._id,
        updates: { status: 'saved', captureSnapshot: true },
      });

      let trackerJob = null;
      if (uj.trackerJobId) {
        const existingTracker = await Job.findOne({ _id: uj.trackerJobId, userId: req.user.id }).lean();
        if (existingTracker) trackerJob = decryptJobDoc(existingTracker, req.userDek);
      }
      if (!trackerJob && detail.job) {
        const encrypted = encryptJobFields(
          {
            link: detail.job.applyUrl || '',
            location: (detail.job.locations || []).map((l) => l.city || l.country).filter(Boolean).join(', '),
            jdText: detail.job.descriptionText || '',
            notes: `Saved from ${detail.source || 'discovery'} (${detail.matchScore}%)`,
          },
          req.userDek
        );
        const createdTracker = await Job.create({
          userId: req.user.id,
          company: detail.job.company,
          title: detail.job.title,
          source: detail.source || 'discovery',
          status: 'Saved',
          matchScore: detail.matchScore,
          postedDate: detail.job.postedAt || null,
          ...encrypted,
        });
        await UserJob.updateOne(
          { _id: uj._id, userId: req.user.id },
          { $set: { trackerJobId: createdTracker._id } }
        );
        trackerJob = decryptJobDoc(createdTracker.toObject(), req.userDek);
      }

      return sendSuccess(res, { job: trackerJob, userJob: detail }, 201);
    }

    const doc = await DiscoveredJob.findOne({ _id: req.params.id, userId: req.user.id });
    if (!doc) throw ApiError.notFound('Discovered job not found.');

    const saved = await saveDiscoveredDocToTracker({
      doc,
      userId: req.user.id,
      userDek: req.userDek,
    });
    return sendSuccess(
      res,
      { job: saved.job, discoveredJob: saved.discoveredJob },
      saved.alreadyExisted ? 200 : 201
    );
  })
);

router.post(
  '/inbox/:id/dismiss',
  validate({ params: idParamSchema }),
  asyncHandler(async (req, res) => {
    const uj = canUseUserJobsModel('findOneAndUpdate')
      ? await UserJob.findOneAndUpdate(
          { _id: req.params.id, userId: req.user.id },
          { $set: { status: 'dismissed', statusUpdatedAt: new Date() } },
          { new: true }
        ).lean()
      : null;
    if (uj) {
      return sendSuccess(res, { userJob: uj });
    }

    const updated = await DiscoveredJob.findOneAndUpdate(
      { _id: req.params.id, userId: req.user.id },
      { $set: { status: 'dismissed' } },
      { new: true }
    ).lean();

    if (!updated) throw ApiError.notFound('Discovered job not found.');
    return sendSuccess(res, {
      discoveredJob: decryptDiscoveredJobDoc(updated, req.userDek),
    });
  })
);

// --- Layer E Manual URL / JD Capture ---

router.post(
  '/capture',
  validate({ body: captureSchema }),
  asyncHandler(async (req, res) => {
    const { url, company, title, location, salaryRangeText, jdText, saveToInbox } = req.body;
    let rawJob = null;

    if (url && (!title || !jdText)) {
      if (isForbiddenJobHost(url)) {
        throw ApiError.forbidden(
          'Automated fetching of this domain is blocked by policy. Please paste the job title and description text below.',
          'FORBIDDEN_SOURCE_DOMAIN'
        );
      }
      const atsHit = parseAtsBoardFromUrl(url);
      if (atsHit && atsHit.platform !== 'rss' && atsHit.platform !== 'sitemap') {
        const resAts = await discoverFromAdapter(atsHit, {
          userId: req.user.id,
          userDek: req.userDek,
          rateLimitMs: 0,
        }).catch(() => ({ jobs: [] }));
        rawJob =
          resAts.jobs.find((j) => j.applyUrl === url || url.includes(j.sourceJobId || '__')) ||
          resAts.jobs[0] ||
          null;
      } else {
        const pageRes = await politeFetch(url, { allowedHosts: [], rateLimitMs: 0, useCache: false });
        const html = pageRes.text || '';
        const jsonLd = extractJsonLdJobPostings(html, url, 'manual_url');
        if (jsonLd.length > 0) rawJob = jsonLd[0];
        else {
          const micro = extractMicrodataJobPostings(html, url, 'manual_url');
          if (micro.length > 0) rawJob = micro[0];
          else {
            const aiRes = await extractJobWithAiFallback({
              html,
              url,
              userId: req.user.id,
              userDek: req.userDek,
            });
            if (aiRes.length > 0) rawJob = aiRes[0];
          }
        }
      }
    }

    if (!rawJob) {
      if (!title && !jdText) {
        throw ApiError.badRequest('Could not extract a job posting from this URL. Paste the Title and JD manually.');
      }
      rawJob = {
        platform: 'manual',
        source: 'manual',
        company: company || 'Company',
        title: title || 'Captured Role',
        location: location || '',
        salaryRangeText: salaryRangeText || '',
        descriptionText: jdText || '',
        applyUrl: url || 'https://manual.jobpilot.local',
        link: url || 'https://manual.jobpilot.local',
        confidence: url && !jdText ? 'low' : 'high',
      };
    }

    const norm = rawJob.normalizedTitle ? rawJob : normalizeRawJob(rawJob);
    const [profileDoc, masterDoc, dealbreakers, roleProfile] = await Promise.all([
      Profile.findOne({ userId: req.user.id }).lean(),
      Resume.findOne({ userId: req.user.id, isMaster: true }).lean(),
      DealbreakerConfig.findOne({ userId: req.user.id }).lean(),
      getOrGenerateRoleProfile({ userId: req.user.id, userDek: req.userDek, useAiSynonyms: false }),
    ]);
    const profile = decryptProfileDoc(profileDoc, req.userDek) || {};
    const masterResume = decryptResumeDoc(masterDoc, req.userDek);
    const masterText = masterResume?.rawText || '';

    const hardFilter = evaluateHardFilters({ job: norm, roleProfile });
    const scored = scoreJobAgainstRoleProfile({ job: norm, roleProfile, masterResumeText: masterText });
    const verdictRes = evaluateShouldIApply({
      job: {
        company: norm.company,
        title: norm.title,
        location: norm.location,
        salaryRangeText: norm.salaryRangeText,
        jdText: norm.descriptionText,
        postedDate: norm.postedAt,
        matchScore: scored.matchScore,
      },
      profile,
      masterResumeText: masterText,
      dealbreakers: dealbreakers || {},
      qualityFlags: scored.qualityFlags,
    });

    let stored = null;
    if (saveToInbox) {
      stored = await createOrLinkManualJob({
        userId: req.user.id,
        userDek: req.userDek,
        input: {
          title: norm.title,
          company: norm.company,
          url: norm.applyUrl,
          location: norm.location,
          salaryRangeText: norm.salaryRangeText,
          jdText: norm.descriptionText,
          source: 'manual_capture',
          postedDate: norm.postedAt,
          status: 'saved',
        },
        matchScore: scored.matchScore,
        verdict: String(verdictRes.verdict || 'maybe').toLowerCase(),
      });
    }

    return sendSuccess(res, {
      job: {
        ...norm,
        matchScore: scored.matchScore,
        scoreBreakdown: scored.scoreBreakdown,
        whyMatched: scored.whyMatched,
        whatsMissing: scored.whatsMissing,
        qualityFlags: scored.qualityFlags,
        verdict: verdictRes.verdict,
        verdictReasons: verdictRes.topReasons,
      },
      hardFilter,
      stored,
    });
  })
);

// --- Discovery Observability & Debug ---

router.post(
  '/debug-url',
  validate({ body: debugUrlSchema }),
  asyncHandler(async (req, res) => {
    const result = await debugJobUrlForUser({
      userId: req.user.id,
      userDek: req.userDek,
      url: req.body.url,
    });
    return sendSuccess(res, result);
  })
);

router.get(
  '/status',
  asyncHandler(async (req, res) => {
    const dbReady = mongoose.connection?.readyState === 1;
    const [sources, events, recentRuns, ingestErrorCount, trackedCompaniesCount] = await Promise.all([
      Source.find({ userId: req.user.id }).sort({ lastRunAt: -1, updatedAt: -1 }).lean(),
      DiscoveryEvent.find({ userId: req.user.id }).sort({ createdAt: -1 }).limit(40).lean(),
      dbReady || DiscoveryRun.find !== mongoose.Model.find
        ? DiscoveryRun.find({}).sort({ startedAt: -1 }).limit(10).lean()
        : [],
      dbReady || IngestError.countDocuments !== mongoose.Model.countDocuments
        ? IngestError.countDocuments().catch(() => 0)
        : 0,
      dbReady || Company.countDocuments !== mongoose.Model.countDocuments
        ? Company.countDocuments({ isActive: true }).catch(() => BUNDLED_300_COMPANIES.length)
        : BUNDLED_300_COMPANIES.length,
    ]);

    const sourceStats = sources.map((s) => {
      let health = 'healthy';
      if (!s.enabled && s.lastRunStatus === 'disabled') health = 'disabled';
      else if ((s.consecutiveFailures || 0) >= 3) health = 'failing';
      else if (s.lastRunStatus === 'error') health = 'degraded';
      else if (!s.lastRunAt) health = 'idle';

      return {
        _id: s._id,
        name: s.name,
        platform: s.platform,
        origin: s.origin || 'manual',
        companyIdentifier: s.companyIdentifier,
        enabled: s.enabled,
        captureRawPayloads: Boolean(s.captureRawPayloads),
        health,
        lastRunAt: s.lastRunAt,
        lastRunStatus: s.lastRunStatus,
        lastRunMessage: s.lastRunMessage,
        lastErrorReason: s.lastErrorReason || '',
        consecutiveFailures: s.consecutiveFailures || 0,
        disabledReason: s.disabledReason || '',
        lastFetchedCount: s.lastFetchedCount || 0,
        lastStoredCount: s.lastStoredCount || 0,
        lastUpdatedCount: s.lastUpdatedCount || 0,
        lastClosedCount: s.lastClosedCount || 0,
        lastDurationMs: s.lastDurationMs || 0,
      };
    });

    return sendSuccess(res, {
      sources: sourceStats,
      trackedCompaniesCount: Math.max(trackedCompaniesCount || 0, BUNDLED_300_COMPANIES.length),
      events,
      recentRuns,
      ingestErrorCount,
      attributions: AGGREGATOR_ATTRIBUTIONS,
    });
  })
);

router.get(
  '/raw-payloads/:sourceId',
  validate({
    params: z.object({
      sourceId: z.string().refine((v) => mongoose.isValidObjectId(v), { message: 'Invalid source ID' }),
    }),
  }),
  asyncHandler(async (req, res) => {
    const src = await Source.findOne({ _id: req.params.sourceId, userId: req.user.id }).lean();
    if (!src) throw ApiError.notFound('Source not found.');

    const docs = await RawPayload.find({ sourceId: src._id })
      .sort({ createdAt: -1 })
      .limit(3)
      .lean();

    const payloads = docs.map((d) => ({
      _id: d._id,
      createdAt: d.createdAt,
      contentHash: d.contentHash,
      byteSize: d.byteSize,
      preview: d.compressedPayload
        ? zlib.gunzipSync(Buffer.from(d.compressedPayload.buffer || d.compressedPayload)).toString('utf8').slice(0, 4000)
        : '',
    }));

    return sendSuccess(res, { payloads });
  })
);

// --- Saved Searches ---

router.get(
  '/saved-searches',
  asyncHandler(async (req, res) => {
    const savedSearches = await SavedSearch.find({ userId: req.user.id })
      .sort({ updatedAt: -1 })
      .lean();
    return sendSuccess(res, { savedSearches });
  })
);

router.post(
  '/saved-searches',
  validate({ body: savedSearchSchema }),
  asyncHandler(async (req, res) => {
    const created = await SavedSearch.create({
      userId: req.user.id,
      ...req.body,
    });
    return sendSuccess(res, { savedSearch: created.toObject() }, 201);
  })
);

router.delete(
  '/saved-searches/:id',
  validate({ params: idParamSchema }),
  asyncHandler(async (req, res) => {
    const deleted = await SavedSearch.findOneAndDelete({
      _id: req.params.id,
      userId: req.user.id,
    }).lean();
    if (!deleted) throw ApiError.notFound('Saved search not found.');
    return sendSuccess(res, { deletedId: req.params.id });
  })
);

router.post(
  '/saved-searches/:id/run',
  validate({ params: idParamSchema }),
  asyncHandler(async (req, res) => {
    const ss = await SavedSearch.findOne({ _id: req.params.id, userId: req.user.id });
    if (!ss) throw ApiError.notFound('Saved search not found.');

    const workModeMap = { all: 'all', remote: 'remote', hybrid: 'hybrid', onsite: 'wfo' };
    const result = await quickSearchPublicJobs({
      userId: req.user.id,
      userDek: req.userDek,
      keywords: ss.keywords || [],
      locations: ss.locations || [],
      ...(ss.platforms?.length > 0 ? { platforms: ss.platforms } : {}),
      workMode: workModeMap[ss.remoteType] || 'all',
      jobType: ss.jobType || 'all',
      region: ss.region || 'all',
      minMatchScore: ss.minScore || 0,
    });

    ss.lastRunAt = new Date();
    ss.lastMatchCount = result.jobs?.length || 0;
    await ss.save();

    return sendSuccess(res, { savedSearch: ss.toObject(), ...result });
  })
);

export default router;
