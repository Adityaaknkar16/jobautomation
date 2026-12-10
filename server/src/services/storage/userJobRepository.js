import mongoose from 'mongoose';
import { JobVersion } from '../../models/JobVersion.js';
import { ManualJob } from '../../models/ManualJob.js';
import { PublicJob } from '../../models/PublicJob.js';
import { UserJob } from '../../models/UserJob.js';
import { ApiError } from '../../utils/apiError.js';
import {
  decryptEnvelope,
  decryptJsonEnvelope,
  encryptEnvelope,
  encryptJsonEnvelope,
} from '../../utils/encryption.js';
import { computeCanonicalUrlHash } from '../duplicateDetector.js';
import { classifyJobLocationTier } from '../discovery/locationEligibility.js';
import { normalizeRawJobForPublicStorage, rawJobIngestSchema } from './saveJobService.js';

function toObjectIdIfValid(id) {
  if (!id) return id;
  return mongoose.isValidObjectId(id) ? new mongoose.Types.ObjectId(String(id)) : id;
}

/**
 * Sanitized public job serializer: never leaks internal `sources` details (`sourceJobId`, `url`, `adapterVersion`).
 */
export function serializePublicJobForClient(jobDoc, { includeDescription = false } = {}) {
  if (!jobDoc) return null;
  const sourceNames = Array.isArray(jobDoc.sources)
    ? Array.from(new Set(jobDoc.sources.map((s) => s?.name).filter(Boolean)))
    : [];

  return {
    _id: jobDoc._id,
    title: jobDoc.title,
    normalizedTitle: jobDoc.normalizedTitle || '',
    company: jobDoc.company,
    companyDomain: jobDoc.companyDomain || '',
    locations: Array.isArray(jobDoc.locations) ? jobDoc.locations : [],
    remoteType: jobDoc.remoteType || 'unknown',
    salary: jobDoc.salary || {
      min: null,
      max: null,
      currency: null,
      period: null,
      isEstimate: false,
      rawText: '',
    },
    employmentType: jobDoc.employmentType || 'unknown',
    seniority: jobDoc.seniority || 'unknown',
    experience: jobDoc.experience || { minYears: null, maxYears: null },
    skills: Array.isArray(jobDoc.skills) ? jobDoc.skills : [],
    applyUrl: jobDoc.applyUrl || jobDoc.canonicalUrl || '',
    postedAt: jobDoc.postedAt || null,
    validThrough: jobDoc.validThrough || null,
    firstSeenAt: jobDoc.firstSeenAt || null,
    lastSeenAt: jobDoc.lastSeenAt || null,
    status: jobDoc.status || 'open',
    quality: jobDoc.quality || { flags: [], ghostRisk: 0, completeness: 0 },
    eligibility: jobDoc.eligibility || null,
    sourceNames,
    sourceCount: Array.isArray(jobDoc.sources) ? jobDoc.sources.length : sourceNames.length,
    ...(includeDescription ? { descriptionText: jobDoc.descriptionText || '' } : {}),
  };
}

/**
 * Decrypt private per-user fields only on the server for the owning userId.
 */
export function decryptUserJobPrivateFields(doc, userDek) {
  if (!doc || !userDek) {
    return { notes: '', snapshot: null, resumeNote: '', appliedAnswers: [], contactNotes: '' };
  }
  return {
    notes: doc.notesEncrypted ? decryptEnvelope(doc.notesEncrypted, userDek) : '',
    snapshot: doc.snapshotEncrypted ? decryptJsonEnvelope(doc.snapshotEncrypted, userDek, null) : null,
    resumeNote: doc.resumeNoteEncrypted ? decryptEnvelope(doc.resumeNoteEncrypted, userDek) : '',
    appliedAnswers: doc.appliedAnswersEncrypted
      ? decryptJsonEnvelope(doc.appliedAnswersEncrypted, userDek, [])
      : [],
    contactNotes: doc.contactNotesEncrypted ? decryptEnvelope(doc.contactNotesEncrypted, userDek) : '',
  };
}

export function decryptManualJobDoc(doc, userDek) {
  if (!doc) return null;
  const applyUrl = doc.applyUrlEncrypted ? decryptEnvelope(doc.applyUrlEncrypted, userDek) : '';
  const descriptionText = doc.descriptionEncrypted
    ? decryptEnvelope(doc.descriptionEncrypted, userDek)
    : '';
  const notes = doc.notesEncrypted ? decryptEnvelope(doc.notesEncrypted, userDek) : '';

  return {
    _id: doc._id,
    userId: doc.userId,
    linkedSharedJobId: doc.linkedSharedJobId || null,
    title: doc.title,
    normalizedTitle: doc.normalizedTitle || '',
    company: doc.company,
    companyDomain: doc.companyDomain || '',
    locations: Array.isArray(doc.locations) ? doc.locations : [],
    remoteType: doc.remoteType || 'unknown',
    salary: doc.salary || { min: null, max: null, currency: null, period: null, isEstimate: false, rawText: '' },
    employmentType: doc.employmentType || 'unknown',
    seniority: doc.seniority || 'unknown',
    experience: doc.experience || { minYears: null, maxYears: null },
    skills: Array.isArray(doc.skills) ? doc.skills : [],
    postedAt: doc.postedAt || null,
    status: doc.status || 'open',
    source: doc.source || 'manual',
    applyUrl,
    descriptionText,
    notes,
    createdAt: doc.createdAt,
  };
}

/**
 * Upsert a scored shared job link into `user_jobs` for one user (idempotent on `{ userId, jobId }`).
 */
export async function upsertUserJobForSharedJob({
  userId,
  jobId,
  matchScore = 0,
  verdict = 'maybe',
  scoreBreakdown = {},
  whyMatched = [],
  whatsMissing = [],
  source = 'discovery',
  locationTier = 2,
  preferredCityRank = 500,
  eligibilityStatus = 'eligible',
  eligibilityReason = '',
  timezoneRequirement = '',
  scamFlagged = false,
  fresherFriendly = false,
  isGovernment = false,
  hasSalary = false,
  markSeen = false,
  now = new Date(),
}) {
  const uid = toObjectIdIfValid(userId);
  const jid = toObjectIdIfValid(jobId);

  const normalizedVerdict = ['yes', 'maybe', 'no'].includes(String(verdict || '').toLowerCase())
    ? String(verdict).toLowerCase()
    : 'maybe';

  const safeTier = Math.max(1, Math.min(4, Number(locationTier) || 2));
  const safeCityRank = Math.max(0, Math.min(999, Number(preferredCityRank) ?? 500));
  const safeEligStatus = ['eligible', 'timezone_mismatch', 'excluded'].includes(eligibilityStatus)
    ? eligibilityStatus
    : 'eligible';

  const existing = await UserJob.findOne({ userId: uid, jobId: jid }).lean();
  if (existing) {
    await UserJob.updateOne(
      { _id: existing._id, userId: uid },
      {
        $set: {
          matchScore,
          verdict: normalizedVerdict,
          scoreBreakdown,
          whyMatched,
          whatsMissing,
          locationTier: safeTier,
          preferredCityRank: safeCityRank,
          eligibilityStatus: safeEligStatus,
          eligibilityReason: String(eligibilityReason || '').slice(0, 240),
          timezoneRequirement: String(timezoneRequirement || '').slice(0, 120),
          scamFlagged: Boolean(scamFlagged),
          fresherFriendly: Boolean(fresherFriendly),
          isGovernment: Boolean(isGovernment),
          hasSalary: Boolean(hasSalary),
        },
      }
    );
    return { action: 'updated', id: String(existing._id) };
  }

  try {
    const created = await UserJob.create({
      userId: uid,
      jobId: jid,
      status: 'new',
      statusUpdatedAt: now,
      matchScore,
      verdict: normalizedVerdict,
      scoreBreakdown,
      whyMatched,
      whatsMissing,
      locationTier: safeTier,
      preferredCityRank: safeCityRank,
      eligibilityStatus: safeEligStatus,
      eligibilityReason: String(eligibilityReason || '').slice(0, 240),
      timezoneRequirement: String(timezoneRequirement || '').slice(0, 120),
      scamFlagged: Boolean(scamFlagged),
      fresherFriendly: Boolean(fresherFriendly),
      isGovernment: Boolean(isGovernment),
      hasSalary: Boolean(hasSalary),
      seenAt: markSeen ? now : null,
      source,
      events: [{ type: 'discovered', at: now, from: '', to: 'new', note: `Matched via ${source}` }],
      schemaVersion: 1,
    });
    return { action: 'created', id: String(created._id) };
  } catch (err) {
    if (err?.code === 11000) {
      await UserJob.updateOne(
        { userId: uid, jobId: jid },
        {
          $set: {
            matchScore,
            verdict: normalizedVerdict,
            scoreBreakdown,
            whyMatched,
            whatsMissing,
            locationTier: safeTier,
            preferredCityRank: safeCityRank,
            eligibilityStatus: safeEligStatus,
            eligibilityReason: String(eligibilityReason || '').slice(0, 240),
            timezoneRequirement: String(timezoneRequirement || '').slice(0, 120),
          },
        }
      );
      return { action: 'updated', id: null };
    }
    throw err;
  }
}

/**
 * Paginated Jobs Inbox query via `$lookup` from `user_jobs` to `jobs` using cursor pagination `(matchScore, _id)`.
 * Projects list fields only — excludes heavy `descriptionText`, `sources` internals, embeddings, and versions.
 */
export async function listUserInboxCursor({
  userId,
  userDek = null,
  status = 'new',
  statuses = null,
  minScore = 0,
  tier = 'all',
  includeExcluded = false,
  remoteType = '',
  country = '',
  city = '',
  state = '',
  platform = '',
  jobType = '',
  fresherFriendly = false,
  hasSalary = false,
  sector = 'all',
  includeScam = false,
  postedWithin = '',
  jobStatus = 'open',
  search = '',
  sortMode = 'priority',
  cursorScore = null,
  cursorId = null,
  page = 1,
  limit = 30,
  includePrivateListFields = false,
} = {}) {
  const uid = toObjectIdIfValid(userId);
  const safeLimit = Math.max(1, Math.min(100, Number(limit) || 30));
  const safePage = Math.max(1, Number(page) || 1);

  const baseMatch = { userId: uid };
  if (Array.isArray(statuses) && statuses.length > 0) {
    baseMatch.status = { $in: statuses };
  } else if (status && status !== 'all') {
    baseMatch.status = status;
  }
  if (Number(minScore) > 0) {
    baseMatch.matchScore = { $gte: Number(minScore) };
  }
  if (!includeScam) {
    baseMatch.$or = [{ scamFlagged: { $ne: true } }, { scamUnhidden: true }];
  }

  const tierMatch = { ...baseMatch };
  const normalizedTier = String(tier || 'all').toLowerCase();
  if (normalizedTier === '1' || normalizedTier === '2' || normalizedTier === '3') {
    tierMatch.locationTier = Number(normalizedTier);
  } else if (normalizedTier === 'excluded' || normalizedTier === '4') {
    tierMatch.locationTier = 4;
  } else if (!includeExcluded) {
    tierMatch.locationTier = { $ne: 4 };
  }

  const matchStage = { ...tierMatch };
  const usingCursor =
    sortMode === 'match' &&
    cursorScore !== null &&
    cursorScore !== undefined &&
    cursorId &&
    mongoose.isValidObjectId(cursorId);

  if (usingCursor) {
    const cScore = Number(cursorScore);
    const cId = new mongoose.Types.ObjectId(String(cursorId));
    matchStage.$or = [
      { matchScore: { $lt: cScore } },
      { matchScore: cScore, _id: { $lt: cId } },
    ];
  }

  const lookupStages = [
    {
      $lookup: {
        from: 'jobs',
        let: { jid: '$jobId' },
        pipeline: [
          { $match: { $expr: { $eq: ['$_id', '$$jid'] } } },
          {
            $project: {
              title: 1,
              normalizedTitle: 1,
              company: 1,
              companyDomain: 1,
              locations: 1,
              remoteType: 1,
              salary: 1,
              employmentType: 1,
              seniority: 1,
              experience: 1,
              skills: 1,
              applyUrl: 1,
              postedAt: 1,
              validThrough: 1,
              firstSeenAt: 1,
              lastSeenAt: 1,
              status: 1,
              quality: 1,
              eligibility: 1,
              indiaMeta: 1,
              govtDetails: 1,
              scam: 1,
              sourceNames: '$sources.name',
              sourceCount: { $size: { $ifNull: ['$sources', []] } },
            },
          },
        ],
        as: 'sharedJobArr',
      },
    },
    {
      $lookup: {
        from: 'manual_jobs',
        let: { mid: '$manualJobId' },
        pipeline: [
          { $match: { $expr: { $eq: ['$_id', '$$mid'] } } },
          {
            $project: {
              title: 1,
              company: 1,
              locations: 1,
              remoteType: 1,
              salary: 1,
              employmentType: 1,
              seniority: 1,
              skills: 1,
              postedAt: 1,
              status: 1,
              applyUrlEncrypted: 1,
            },
          },
        ],
        as: 'manualJobArr',
      },
    },
    {
      $addFields: {
        publicJob: { $arrayElemAt: ['$sharedJobArr', 0] },
        manualJob: { $arrayElemAt: ['$manualJobArr', 0] },
        postedSort: {
          $ifNull: [
            { $arrayElemAt: ['$sharedJobArr.postedAt', 0] },
            {
              $ifNull: [
                { $arrayElemAt: ['$manualJobArr.postedAt', 0] },
                { $ifNull: ['$statusUpdatedAt', '$createdAt'] },
              ],
            },
          ],
        },
        effTier: { $ifNull: ['$locationTier', 2] },
        effCityRank: { $ifNull: ['$preferredCityRank', 500] },
      },
    },
  ];

  const postLookupFilters = [];
  if (jobStatus && jobStatus !== 'all') {
    postLookupFilters.push({
      $or: [{ 'publicJob.status': jobStatus }, { 'manualJob.status': jobStatus }],
    });
  }
  if (remoteType && remoteType !== 'all') {
    const mappedRemote = remoteType === 'wfo' ? 'onsite' : remoteType;
    postLookupFilters.push({
      $or: [{ 'publicJob.remoteType': mappedRemote }, { 'manualJob.remoteType': mappedRemote }],
    });
  }
  if (jobType && jobType !== 'all') {
    postLookupFilters.push({
      $or: [{ 'publicJob.employmentType': jobType }, { 'manualJob.employmentType': jobType }],
    });
  }
  if (country && country !== 'all') {
    const cc = String(country).toUpperCase();
    if (cc === 'IN' || cc === 'INDIA') {
      postLookupFilters.push({
        $or: [
          { 'publicJob.locations.country': 'IN' },
          { 'publicJob.eligibility.countriesAllowed': 'IN' },
          { 'manualJob.locations.country': 'IN' },
        ],
      });
    } else if (cc === 'WORLDWIDE') {
      postLookupFilters.push({
        $or: [
          { 'publicJob.eligibility.regionsAllowed': 'GLOBAL' },
          { 'publicJob.remoteType': 'remote' },
        ],
      });
    } else if (cc.length === 2) {
      postLookupFilters.push({
        $or: [
          { 'publicJob.locations.country': cc },
          { 'publicJob.eligibility.countriesAllowed': cc },
          { 'manualJob.locations.country': cc },
        ],
      });
    }
  }
  if (city) {
    const cityRx = new RegExp(city.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i');
    postLookupFilters.push({
      $or: [{ 'publicJob.locations.city': cityRx }, { 'manualJob.locations.city': cityRx }],
    });
  }
  if (platform && platform !== 'all') {
    const pfRx = new RegExp(`^${platform.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?::|$)`, 'i');
    postLookupFilters.push({
      $or: [{ 'publicJob.sourceNames': pfRx }, { source: pfRx }],
    });
  }
  if (postedWithin && postedWithin !== 'all') {
    const hoursMap = { '24h': 24, '3d': 72, '7d': 168, '30d': 720 };
    const hrs = hoursMap[postedWithin];
    if (hrs) {
      const cutoff = new Date(Date.now() - hrs * 3600000);
      postLookupFilters.push({ postedSort: { $gte: cutoff } });
    }
  }
  if (search) {
    const qRx = new RegExp(search.trim().replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i');
    postLookupFilters.push({
      $or: [
        { 'publicJob.title': qRx },
        { 'publicJob.indiaMeta.originalTitle': qRx },
        { 'publicJob.company': qRx },
        { 'publicJob.skills': qRx },
        { 'manualJob.title': qRx },
        { 'manualJob.company': qRx },
      ],
    });
  }
  if (state) {
    const stRx = new RegExp(state.trim().replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i');
    postLookupFilters.push({
      $or: [
        { 'publicJob.locations.state': stRx },
        { 'publicJob.indiaMeta.states': stRx },
      ],
    });
  }
  if (fresherFriendly) {
    postLookupFilters.push({
      $or: [
        { fresherFriendly: true },
        { 'publicJob.indiaMeta.fresherFriendly': true },
        { 'publicJob.employmentType': 'internship' },
      ],
    });
  }
  if (hasSalary) {
    postLookupFilters.push({
      $or: [
        { hasSalary: true },
        { 'publicJob.salary.min': { $ne: null } },
        { 'publicJob.salary.max': { $ne: null } },
      ],
    });
  }
  if (sector === 'government') {
    postLookupFilters.push({
      $or: [{ isGovernment: true }, { 'publicJob.govtDetails.isGovernment': true }],
    });
  } else if (sector === 'private') {
    postLookupFilters.push({
      isGovernment: { $ne: true },
      'publicJob.govtDetails.isGovernment': { $ne: true },
    });
  }

  const sortStage =
    sortMode === 'recent'
      ? { postedSort: -1, statusUpdatedAt: -1, _id: -1 }
      : sortMode === 'match'
        ? { matchScore: -1, effTier: 1, _id: -1 }
        : { effTier: 1, effCityRank: 1, matchScore: -1, postedSort: -1, _id: -1 };

  const skipCount = usingCursor ? 0 : (safePage - 1) * safeLimit;

  const pipeline = [
    { $match: matchStage },
    ...lookupStages,
    ...(postLookupFilters.length > 0 ? [{ $match: { $and: postLookupFilters } }] : []),
    { $sort: sortStage },
    { $project: { sharedJobArr: 0, manualJobArr: 0 } },
    ...(skipCount > 0 ? [{ $skip: skipCount }] : []),
    { $limit: safeLimit + 1 },
  ];

  // Aggregate total matching & per-tier counts across the user's status filter (before tier slice)
  const countPipeline = [
    { $match: baseMatch },
    ...lookupStages,
    ...(postLookupFilters.length > 0 ? [{ $match: { $and: postLookupFilters } }] : []),
    {
      $group: {
        _id: '$effTier',
        count: { $sum: 1 },
      },
    },
  ];

  const [rows, tierAgg, newUnseenCount, scamHiddenCount] = await Promise.all([
    UserJob.aggregate(pipeline),
    UserJob.aggregate(countPipeline),
    UserJob.countDocuments({
      userId: uid,
      status: 'new',
      seenAt: null,
      locationTier: { $ne: 4 },
      scamFlagged: { $ne: true },
    }).catch(() => 0),
    UserJob.countDocuments({
      userId: uid,
      status: status && status !== 'all' ? status : 'new',
      scamFlagged: true,
      scamUnhidden: { $ne: true },
    }).catch(() => 0),
  ]);

  const tierCounts = { tier1: 0, tier2: 0, tier3: 0, excluded: 0 };
  for (const row of tierAgg) {
    if (row._id === 1) tierCounts.tier1 += row.count;
    else if (row._id === 2) tierCounts.tier2 += row.count;
    else if (row._id === 3) tierCounts.tier3 += row.count;
    else if (row._id === 4) tierCounts.excluded += row.count;
  }

  const totalMatchingCount =
    normalizedTier === '1'
      ? tierCounts.tier1
      : normalizedTier === '2'
        ? tierCounts.tier2
        : normalizedTier === '3'
          ? tierCounts.tier3
          : normalizedTier === 'excluded' || normalizedTier === '4'
            ? tierCounts.excluded
            : includeExcluded
              ? tierCounts.tier1 + tierCounts.tier2 + tierCounts.tier3 + tierCounts.excluded
              : tierCounts.tier1 + tierCounts.tier2 + tierCounts.tier3;

  const hasMore = rows.length > safeLimit;
  const pageRows = hasMore ? rows.slice(0, safeLimit) : rows;

  const items = pageRows.map((row) => {
    const job = row.publicJob || null;
    const manual = row.manualJob || null;
    const baseJob = job
      ? {
          _id: job._id,
          title: job.title,
          normalizedTitle: job.normalizedTitle,
          company: job.company,
          companyDomain: job.companyDomain,
          locations: job.locations || [],
          remoteType: job.remoteType || 'unknown',
          salary: job.salary || {
            min: null,
            max: null,
            currency: null,
            period: null,
            isEstimate: false,
            rawText: '',
          },
          employmentType: job.employmentType || 'unknown',
          seniority: job.seniority || 'unknown',
          experience: job.experience || { minYears: null, maxYears: null },
          skills: job.skills || [],
          applyUrl: job.applyUrl || '',
          postedAt: job.postedAt || null,
          status: job.status || 'open',
          quality: job.quality || { flags: [], ghostRisk: 0, completeness: 0 },
          eligibility: job.eligibility || null,
          indiaMeta: job.indiaMeta || null,
          govtDetails: job.govtDetails || null,
          scam: job.scam || { isFlagged: false, riskScore: 0, reasons: [], reportedCount: 0 },
          sourceNames: Array.from(new Set(job.sourceNames || [])),
          sourceCount: job.sourceCount || 0,
        }
      : manual
        ? {
            _id: manual._id,
            title: manual.title,
            company: manual.company,
            locations: manual.locations || [],
            remoteType: manual.remoteType || 'unknown',
            salary: manual.salary || {
              min: null,
              max: null,
              currency: null,
              period: null,
              isEstimate: false,
              rawText: '',
            },
            employmentType: manual.employmentType || 'unknown',
            seniority: manual.seniority || 'unknown',
            skills: manual.skills || [],
            applyUrl: userDek && manual.applyUrlEncrypted ? decryptEnvelope(manual.applyUrlEncrypted, userDek) : '',
            postedAt: manual.postedAt || null,
            status: manual.status || 'open',
            eligibility: null,
            sourceNames: ['manual'],
            sourceCount: 1,
          }
        : null;

    const priv =
      includePrivateListFields && userDek ? decryptUserJobPrivateFields(row, userDek) : undefined;

    return {
      _id: row._id,
      userId: row.userId,
      jobId: row.jobId || null,
      manualJobId: row.manualJobId || null,
      status: row.status,
      statusUpdatedAt: row.statusUpdatedAt,
      followUpAt: row.followUpAt || null,
      matchScore: row.matchScore ?? 0,
      verdict: row.verdict || 'maybe',
      scoreBreakdown: row.scoreBreakdown || null,
      whyMatched: row.whyMatched || [],
      whatsMissing: row.whatsMissing || [],
      tags: row.tags || [],
      locationTier: row.locationTier ?? 2,
      preferredCityRank: row.preferredCityRank ?? 500,
      eligibilityStatus: row.eligibilityStatus || 'eligible',
      eligibilityReason: row.eligibilityReason || '',
      timezoneRequirement: row.timezoneRequirement || '',
      scamFlagged: Boolean(row.scamFlagged || baseJob?.scam?.isFlagged),
      scamUnhidden: Boolean(row.scamUnhidden),
      fresherFriendly: Boolean(row.fresherFriendly || baseJob?.indiaMeta?.fresherFriendly),
      isGovernment: Boolean(row.isGovernment || baseJob?.govtDetails?.isGovernment),
      hasSalary: Boolean(row.hasSalary || baseJob?.salary?.min != null || baseJob?.salary?.max != null),
      seenAt: row.seenAt || null,
      isNewUnseen: !row.seenAt,
      appliedAt: row.appliedAt || null,
      source: row.source || 'discovery',
      job: baseJob,
      ...(priv ? { private: priv } : {}),
    };
  });

  const last = pageRows[pageRows.length - 1];
  const nextCursor =
    hasMore && last ? { cursorScore: last.matchScore ?? 0, cursorId: String(last._id) } : null;

  return {
    items,
    hasMore,
    nextCursor,
    totalCount: totalMatchingCount,
    page: safePage,
    limit: safeLimit,
    totalPages: Math.max(1, Math.ceil(totalMatchingCount / safeLimit)),
    tierCounts,
    newSinceLastVisitCount: newUnseenCount,
    scamCount: scamHiddenCount,
  };
}

/**
 * Detail view: strictly user-scoped `user_jobs` lookup + full `descriptionText`, `job_versions`, and decrypted private fields.
 */
export async function getUserJobDetail({ userId, userDek, userJobId }) {
  const uid = toObjectIdIfValid(userId);
  const id = toObjectIdIfValid(userJobId);

  const userJob = await UserJob.findOne({ _id: id, userId: uid }).lean();
  if (!userJob) {
    throw ApiError.notFound('User job record not found.');
  }

  let job = null;
  let versions = [];

  if (userJob.jobId) {
    const [publicDoc, versionDocs] = await Promise.all([
      PublicJob.findById(userJob.jobId).lean(),
      JobVersion.find({ jobId: userJob.jobId }).sort({ changedAt: -1 }).limit(20).lean(),
    ]);
    job = serializePublicJobForClient(publicDoc, { includeDescription: true });
    versions = versionDocs;
  } else if (userJob.manualJobId) {
    const manualDoc = await ManualJob.findOne({
      _id: userJob.manualJobId,
      userId: uid,
    }).lean();
    if (manualDoc) job = decryptManualJobDoc(manualDoc, userDek);
  }

  return {
    _id: userJob._id,
    userId: userJob.userId,
    jobId: userJob.jobId || null,
    manualJobId: userJob.manualJobId || null,
    status: userJob.status,
    statusUpdatedAt: userJob.statusUpdatedAt,
    followUpAt: userJob.followUpAt || null,
    matchScore: userJob.matchScore ?? 0,
    verdict: userJob.verdict || 'maybe',
    scoreBreakdown: userJob.scoreBreakdown || null,
    whyMatched: userJob.whyMatched || [],
    whatsMissing: userJob.whatsMissing || [],
    tags: userJob.tags || [],
    linkedResumeVersionId: userJob.linkedResumeVersionId || null,
    events: userJob.events || [],
    appliedAt: userJob.appliedAt || null,
    source: userJob.source || 'discovery',
    job,
    versions,
    ...decryptUserJobPrivateFields(userJob, userDek),
  };
}

/**
 * Update a user_job's private fields/status and capture an encrypted snapshot on save/apply.
 */
export async function updateUserJobForUser({
  userId,
  userDek,
  userJobId,
  updates = {},
  now = new Date(),
}) {
  const uid = toObjectIdIfValid(userId);
  const id = toObjectIdIfValid(userJobId);
  const doc = await UserJob.findOne({ _id: id, userId: uid });
  if (!doc) {
    throw ApiError.notFound('User job record not found.');
  }

  const prevStatus = doc.status;
  if (updates.status && updates.status !== prevStatus) {
    doc.status = updates.status;
    doc.statusUpdatedAt = now;
    if (updates.status === 'applied' && !doc.appliedAt) {
      doc.appliedAt = now;
    }
    const nextEvents = [
      ...(doc.events || []),
      {
        type: 'status_change',
        at: now,
        from: prevStatus,
        to: updates.status,
        note: String(updates.eventNote || '').slice(0, 400),
      },
    ];
    doc.events = nextEvents.slice(-50);
  }

  if (updates.followUpAt !== undefined) doc.followUpAt = updates.followUpAt || null;
  if (Array.isArray(updates.tags)) doc.tags = updates.tags;
  if (updates.linkedResumeVersionId !== undefined) {
    doc.linkedResumeVersionId = updates.linkedResumeVersionId || null;
  }

  if (updates.notes !== undefined) {
    doc.notesEncrypted = updates.notes ? encryptEnvelope(updates.notes, userDek) : null;
  }
  if (updates.resumeNote !== undefined) {
    doc.resumeNoteEncrypted = updates.resumeNote ? encryptEnvelope(updates.resumeNote, userDek) : null;
  }
  if (updates.appliedAnswers !== undefined) {
    doc.appliedAnswersEncrypted = updates.appliedAnswers
      ? encryptJsonEnvelope(updates.appliedAnswers, userDek)
      : null;
  }
  if (updates.contactNotes !== undefined) {
    doc.contactNotesEncrypted = updates.contactNotes
      ? encryptEnvelope(updates.contactNotes, userDek)
      : null;
  }

  if ((updates.captureSnapshot || ['saved', 'applied'].includes(updates.status)) && !doc.snapshotEncrypted) {
    let snapSource = null;
    if (doc.jobId) {
      const pub = await PublicJob.findById(doc.jobId).lean();
      if (pub) {
        snapSource = {
          title: pub.title,
          company: pub.company,
          descriptionText: pub.descriptionText || '',
          url: pub.applyUrl || pub.canonicalUrl || '',
          retrievedAt: now.toISOString(),
        };
      }
    } else if (doc.manualJobId) {
      const man = await ManualJob.findOne({ _id: doc.manualJobId, userId: uid }).lean();
      if (man) {
        const dec = decryptManualJobDoc(man, userDek);
        snapSource = {
          title: dec.title,
          company: dec.company,
          descriptionText: dec.descriptionText || '',
          url: dec.applyUrl || '',
          retrievedAt: now.toISOString(),
        };
      }
    }
    if (snapSource) {
      doc.snapshotEncrypted = encryptJsonEnvelope(snapSource, userDek);
    }
  }

  await doc.save();
  return getUserJobDetail({ userId: uid, userDek, userJobId: doc._id });
}

/**
 * Create a private encrypted manual job, first checking shared `jobs` for matches and linking in a transaction.
 */
export async function createOrLinkManualJob({
  userId,
  userDek,
  input,
  matchScore = 0,
  verdict = 'maybe',
  now = new Date(),
}) {
  const uid = toObjectIdIfValid(userId);
  const parsed = rawJobIngestSchema.parse({
    title: input.title,
    company: input.company,
    applyUrl: input.url || input.link || '',
    location: input.location || '',
    salaryRangeText: input.salaryRangeText || '',
    descriptionText: input.jdText || input.descriptionText || '',
    source: input.source || 'manual',
    postedAt: input.postedDate || input.postedAt || null,
  });

  const norm = normalizeRawJobForPublicStorage(parsed, { now });
  const existingShared = await PublicJob.findOne({
    $or: [
      { fingerprint: norm.fingerprint },
      ...(norm.canonicalUrl ? [{ canonicalUrl: norm.canonicalUrl }] : []),
    ],
  }).lean();

  const applyUrlCipher = encryptEnvelope(norm.applyUrl || input.url || '', userDek);
  const descCipher = encryptEnvelope(norm.descriptionText || '', userDek);
  const notesCipher = input.notes ? encryptEnvelope(input.notes, userDek) : null;
  const snapshotCipher = encryptJsonEnvelope(
    {
      title: norm.title,
      company: norm.company,
      descriptionText: norm.descriptionText || '',
      url: norm.applyUrl || '',
      retrievedAt: now.toISOString(),
    },
    userDek
  );

  const runWork = async (session = null) => {
    const opts = session ? { session } : {};
    const [manualDoc] = await ManualJob.create(
      [
        {
          userId: uid,
          linkedSharedJobId: existingShared ? existingShared._id : null,
          fingerprint: norm.fingerprint,
          canonicalUrlHash: computeCanonicalUrlHash(norm.canonicalUrl || norm.applyUrl || ''),
          title: norm.title,
          normalizedTitle: norm.normalizedTitle,
          company: norm.company,
          companyDomain: norm.companyDomain,
          locations: norm.locations,
          remoteType: norm.remoteType,
          salary: norm.salary,
          employmentType: norm.employmentType,
          seniority: norm.seniority,
          experience: norm.experience,
          skills: norm.skills,
          postedAt: norm.postedAt,
          validThrough: norm.validThrough,
          status: 'open',
          source: input.source || 'manual',
          applyUrlEncrypted: applyUrlCipher,
          descriptionEncrypted: descCipher,
          notesEncrypted: notesCipher,
          schemaVersion: 1,
        },
      ],
      opts
    );

    const status = input.status === 'applied' ? 'applied' : 'saved';
    const tierInfo = classifyJobLocationTier({ job: norm });
    const userJobPayload = {
      userId: uid,
      jobId: existingShared ? existingShared._id : null,
      manualJobId: manualDoc._id,
      status,
      statusUpdatedAt: now,
      matchScore,
      verdict,
      locationTier: tierInfo.locationTier,
      preferredCityRank: tierInfo.preferredCityRank,
      eligibilityStatus: tierInfo.eligibilityStatus,
      eligibilityReason: tierInfo.eligibilityReason,
      timezoneRequirement: tierInfo.timezoneRequirement,
      seenAt: now,
      source: input.source || 'manual',
      notesEncrypted: notesCipher,
      snapshotEncrypted: snapshotCipher,
      events: [{ type: 'created', at: now, from: '', to: status, note: existingShared ? 'Linked to shared job' : 'Saved manual job' }],
      schemaVersion: 1,
    };

    let userJobDoc;
    if (existingShared) {
      userJobDoc = await UserJob.findOneAndUpdate(
        { userId: uid, jobId: existingShared._id },
        {
          $set: {
            manualJobId: manualDoc._id,
            status,
            statusUpdatedAt: now,
            snapshotEncrypted: snapshotCipher,
            ...(notesCipher ? { notesEncrypted: notesCipher } : {}),
          },
          $setOnInsert: {
            userId: uid,
            jobId: existingShared._id,
            matchScore,
            verdict,
            source: input.source || 'manual',
            events: userJobPayload.events,
            schemaVersion: 1,
          },
        },
        { new: true, upsert: true, ...opts }
      );
    } else {
      const created = await UserJob.create([userJobPayload], opts);
      userJobDoc = created[0];
    }

    return { manualDoc, userJobDoc, linkedSharedJob: Boolean(existingShared) };
  };

  let result;
  if (mongoose.connection?.readyState === 1) {
    const session = await mongoose.startSession();
    try {
      await session.withTransaction(async () => {
        result = await runWork(session);
      });
    } catch (err) {
      // Single-node Mongo without replica set does not support transactions -> fallback cleanly
      if (/Transaction numbers are only allowed on a replica set/i.test(err?.message || '')) {
        result = await runWork(null);
      } else {
        throw err;
      }
    } finally {
      await session.endSession().catch(() => {});
    }
  } else {
    result = await runWork(null);
  }

  return result;
}
