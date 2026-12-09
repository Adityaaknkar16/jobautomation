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
  now = new Date(),
}) {
  const uid = toObjectIdIfValid(userId);
  const jid = toObjectIdIfValid(jobId);

  const normalizedVerdict = ['yes', 'maybe', 'no'].includes(String(verdict || '').toLowerCase())
    ? String(verdict).toLowerCase()
    : 'maybe';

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
  remoteType = '',
  country = '',
  city = '',
  jobStatus = 'open',
  search = '',
  cursorScore = null,
  cursorId = null,
  limit = 30,
  includePrivateListFields = false,
} = {}) {
  const uid = toObjectIdIfValid(userId);
  const safeLimit = Math.max(1, Math.min(100, Number(limit) || 30));

  const matchStage = { userId: uid };
  if (Array.isArray(statuses) && statuses.length > 0) {
    matchStage.status = { $in: statuses };
  } else if (status && status !== 'all') {
    matchStage.status = status;
  }
  if (Number(minScore) > 0) {
    matchStage.matchScore = { $gte: Number(minScore) };
  }

  if (cursorScore !== null && cursorScore !== undefined && cursorId && mongoose.isValidObjectId(cursorId)) {
    const cScore = Number(cursorScore);
    const cId = new mongoose.Types.ObjectId(String(cursorId));
    matchStage.$or = [
      { matchScore: { $lt: cScore } },
      { matchScore: cScore, _id: { $lt: cId } },
    ];
  }

  const pipeline = [
    { $match: matchStage },
    { $sort: { matchScore: -1, _id: -1 } },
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
      },
    },
  ];

  const postLookupFilters = [];
  if (jobStatus && jobStatus !== 'all') {
    postLookupFilters.push({
      $or: [
        { 'publicJob.status': jobStatus },
        { 'manualJob.status': jobStatus },
      ],
    });
  }
  if (remoteType && remoteType !== 'all') {
    postLookupFilters.push({
      $or: [
        { 'publicJob.remoteType': remoteType },
        { 'manualJob.remoteType': remoteType },
      ],
    });
  }
  if (country) {
    postLookupFilters.push({
      $or: [
        { 'publicJob.locations.country': country.toUpperCase() },
        { 'manualJob.locations.country': country.toUpperCase() },
      ],
    });
  }
  if (city) {
    const cityRx = new RegExp(city.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i');
    postLookupFilters.push({
      $or: [
        { 'publicJob.locations.city': cityRx },
        { 'manualJob.locations.city': cityRx },
      ],
    });
  }
  if (search) {
    const qRx = new RegExp(search.trim().replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i');
    postLookupFilters.push({
      $or: [
        { 'publicJob.title': qRx },
        { 'publicJob.company': qRx },
        { 'manualJob.title': qRx },
        { 'manualJob.company': qRx },
      ],
    });
  }
  if (postLookupFilters.length > 0) {
    pipeline.push({ $match: { $and: postLookupFilters } });
  }

  pipeline.push(
    { $project: { sharedJobArr: 0, manualJobArr: 0 } },
    { $limit: safeLimit + 1 }
  );

  const rows = await UserJob.aggregate(pipeline);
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
          salary: job.salary || { min: null, max: null, currency: null, period: null, isEstimate: false, rawText: '' },
          employmentType: job.employmentType || 'unknown',
          seniority: job.seniority || 'unknown',
          experience: job.experience || { minYears: null, maxYears: null },
          skills: job.skills || [],
          applyUrl: job.applyUrl || '',
          postedAt: job.postedAt || null,
          status: job.status || 'open',
          quality: job.quality || { flags: [], ghostRisk: 0, completeness: 0 },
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
            salary: manual.salary || { min: null, max: null, currency: null, period: null, isEstimate: false, rawText: '' },
            employmentType: manual.employmentType || 'unknown',
            seniority: manual.seniority || 'unknown',
            skills: manual.skills || [],
            applyUrl: userDek && manual.applyUrlEncrypted ? decryptEnvelope(manual.applyUrlEncrypted, userDek) : '',
            postedAt: manual.postedAt || null,
            status: manual.status || 'open',
            sourceNames: ['manual'],
            sourceCount: 1,
          }
        : null;

    const priv =
      includePrivateListFields && userDek
        ? decryptUserJobPrivateFields(row, userDek)
        : undefined;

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
      appliedAt: row.appliedAt || null,
      source: row.source || 'discovery',
      job: baseJob,
      ...(priv ? { private: priv } : {}),
    };
  });

  const last = pageRows[pageRows.length - 1];
  const nextCursor =
    hasMore && last ? { cursorScore: last.matchScore ?? 0, cursorId: String(last._id) } : null;

  return { items, hasMore, nextCursor };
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
    const userJobPayload = {
      userId: uid,
      jobId: existingShared ? existingShared._id : null,
      manualJobId: manualDoc._id,
      status,
      statusUpdatedAt: now,
      matchScore,
      verdict,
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
