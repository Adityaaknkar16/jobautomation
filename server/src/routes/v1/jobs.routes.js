import express from 'express';
import mongoose from 'mongoose';
import { z } from 'zod';
import { Job, JOB_STATUSES } from '../../models/Job.js';
import { Application } from '../../models/Application.js';
import { Resume } from '../../models/Resume.js';
import { Profile } from '../../models/Profile.js';
import { DealbreakerConfig } from '../../models/DealbreakerConfig.js';
import { JobSnapshot } from '../../models/JobSnapshot.js';
import { requireAuth } from '../../middleware/auth.js';
import { validate } from '../../middleware/validate.js';
import { ApiError } from '../../utils/apiError.js';
import { asyncHandler, sendSuccess } from '../../utils/apiResponse.js';
import { computeDashboardMetrics } from '../../services/dashboardMetrics.js';
import { handleDiscoveryInboxQuery } from './discover.routes.js';
import {
  decryptApplicationHistory,
  decryptJobDoc,
  decryptProfileDoc,
  decryptResumeDoc,
  decryptSnapshotDoc,
  encryptHistoryNote,
  encryptJobFields,
} from '../../services/fieldCrypto.js';
import {
  computeCanonicalUrlHash,
  computeJdFingerprint,
  findDuplicateJobs,
} from '../../services/duplicateDetector.js';
import { computeLineDiff, createPostingSnapshot } from '../../services/postingSnapshot.js';
import { evaluateShouldIApply } from '../../services/applyVerdict.js';

const router = express.Router();
router.use(requireAuth);

const statusEnum = z.enum(JOB_STATUSES);

const optionalSafeUrl = z
  .string()
  .trim()
  .max(1000)
  .refine(
    (val) => {
      if (!val) return true;
      try {
        const parsed = new URL(val);
        return parsed.protocol === 'http:' || parsed.protocol === 'https:';
      } catch {
        return false;
      }
    },
    { message: 'Link must be a valid http:// or https:// URL' }
  );

const optionalObjectId = z
  .union([
    z.null(),
    z.literal(''),
    z.string().refine((v) => mongoose.isValidObjectId(v), { message: 'Invalid ObjectId' }),
  ])
  .optional();

const createJobSchema = z.object({
  company: z.string().trim().min(1, 'Company is required').max(160),
  title: z.string().trim().min(1, 'Job title is required').max(200),
  link: optionalSafeUrl.optional().default(''),
  source: z.string().trim().max(100).optional().default('Manual'),
  location: z.string().trim().max(160).optional().default(''),
  jdText: z.string().max(100000).optional().default(''),
  status: statusEnum.optional().default('Saved'),
  notes: z.string().max(20000).optional().default(''),
  followUpDate: z.union([z.null(), z.literal(''), z.coerce.date()]).optional(),
  postedDate: z.union([z.null(), z.literal(''), z.coerce.date()]).optional(),
  salaryRangeText: z.string().trim().max(160).optional().default(''),
  matchScore: z.union([z.null(), z.coerce.number().min(0).max(100)]).optional(),
  linkedResumeVersionId: optionalObjectId,
  emailStyleUsed: z.string().trim().max(100).optional().default(''),
  overrideDuplicate: z.boolean().optional().default(false),
});

const updateJobSchema = createJobSchema.partial().extend({
  order: z.coerce.number().int().min(0).optional(),
  statusNote: z.string().trim().max(500).optional(),
});

const moveJobSchema = z.object({
  status: statusEnum,
  order: z.coerce.number().int().min(0).optional(),
  note: z.string().trim().max(500).optional(),
});

const checkDuplicateSchema = z.object({
  company: z.string().trim().optional().default(''),
  title: z.string().trim().optional().default(''),
  link: z.string().trim().optional().default(''),
  jdText: z.string().optional().default(''),
});

const reSnapshotSchema = z.object({
  jdText: z.string().max(100000).optional(),
  title: z.string().trim().max(200).optional(),
  link: optionalSafeUrl.optional(),
  postedDate: z.union([z.null(), z.literal(''), z.coerce.date()]).optional(),
});

const verdictPreviewSchema = z.object({
  company: z.string().trim().optional().default(''),
  title: z.string().trim().optional().default(''),
  location: z.string().trim().optional().default(''),
  salaryRangeText: z.string().trim().optional().default(''),
  jdText: z.string().optional().default(''),
  postedDate: z.union([z.null(), z.literal(''), z.coerce.date()]).optional(),
  matchScore: z.union([z.null(), z.coerce.number().min(0).max(100)]).optional(),
});

const listQuerySchema = z.object({
  view: z.enum(['tracker', 'inbox']).optional(),
  status: z.string().trim().max(30).optional(),
  q: z.string().trim().max(200).optional(),
  tier: z.string().trim().max(20).optional(),
  includeExcluded: z.string().trim().max(10).optional(),
  country: z.string().trim().max(30).optional(),
  remoteType: z.string().trim().max(30).optional(),
  workMode: z.string().trim().max(30).optional(),
  jobType: z.string().trim().max(30).optional(),
  region: z.string().trim().max(30).optional(),
  city: z.string().trim().max(80).optional(),
  state: z.string().trim().max(80).optional(),
  platform: z.string().trim().max(40).optional(),
  postedWithin: z.string().trim().max(20).optional(),
  lifecycleStatus: z.string().trim().max(20).optional(),
  minScore: z.coerce.number().min(0).max(100).optional(),
  fresher: z.string().trim().max(10).optional(),
  hasSalary: z.string().trim().max(10).optional(),
  sector: z.enum(['all', 'government', 'private']).optional(),
  includeScam: z.string().trim().max(10).optional(),
  sort: z.string().trim().max(20).optional(),
  page: z.coerce.number().int().min(1).max(1000).optional(),
  limit: z.coerce.number().int().min(1).max(100).optional(),
  cursorScore: z.coerce.number().optional(),
  cursorId: z.string().trim().max(40).optional(),
});

const idParamSchema = z.object({
  id: z.string().refine((v) => mongoose.isValidObjectId(v), { message: 'Invalid job ID' }),
});

async function verifyOwnedResume(userId, resumeId) {
  if (!resumeId) return null;
  const resume = await Resume.findOne({ _id: resumeId, userId }).lean();
  if (!resume) {
    throw ApiError.badRequest('Linked resume version not found.');
  }
  return resume._id;
}

router.get(
  '/dashboard',
  asyncHandler(async (req, res) => {
    const [jobs, applications] = await Promise.all([
      Job.find({ userId: req.user.id }).lean(),
      Application.find({ userId: req.user.id }).lean(),
    ]);

    const decryptedApps = applications.map((a) => ({
      ...a,
      history: decryptApplicationHistory(a.history || [], req.userDek),
    }));

    const metrics = computeDashboardMetrics({ jobs, applications: decryptedApps });
    return sendSuccess(res, metrics);
  })
);

router.post(
  '/check-duplicate',
  validate({ body: checkDuplicateSchema }),
  asyncHandler(async (req, res) => {
    const existingDocs = await Job.find({ userId: req.user.id }).lean();
    const existingJobs = existingDocs.map((d) => decryptJobDoc(d, req.userDek));
    const matches = findDuplicateJobs({
      existingJobs,
      ...req.body,
    });
    return sendSuccess(res, {
      duplicateDetected: matches.length > 0,
      matches,
    });
  })
);

router.post(
  '/verdict-preview',
  validate({ body: verdictPreviewSchema }),
  asyncHandler(async (req, res) => {
    const [profileDoc, masterDoc, dealbreakers] = await Promise.all([
      Profile.findOne({ userId: req.user.id }).lean(),
      Resume.findOne({ userId: req.user.id, isMaster: true }).lean(),
      DealbreakerConfig.findOne({ userId: req.user.id }).lean(),
    ]);

    const profile = decryptProfileDoc(profileDoc, req.userDek) || {};
    const masterResume = decryptResumeDoc(masterDoc, req.userDek);

    const verdict = evaluateShouldIApply({
      job: req.body,
      profile,
      masterResumeText: masterResume?.rawText || '',
      dealbreakers: dealbreakers || {},
    });

    return sendSuccess(res, verdict);
  })
);

router.get(
  '/',
  validate({ query: listQuerySchema }),
  asyncHandler(async (req, res) => {
    const isInboxRequest =
      req.query.view === 'inbox' ||
      ['new', 'saved', 'applied', 'dismissed', 'all'].includes(req.query.status || '') ||
      req.query.tier !== undefined ||
      req.query.includeExcluded !== undefined ||
      req.query.postedWithin !== undefined ||
      req.query.page !== undefined ||
      req.query.platform !== undefined ||
      req.query.state !== undefined ||
      req.query.hasSalary !== undefined ||
      req.query.sector !== undefined ||
      req.query.includeScam !== undefined;

    if (isInboxRequest) {
      return handleDiscoveryInboxQuery(req, res);
    }

    const filter = { userId: req.user.id };
    if (req.query.status) {
      if (!JOB_STATUSES.includes(req.query.status)) {
        throw ApiError.badRequest('Invalid job status filter.');
      }
      filter.status = req.query.status;
    }

    const jobs = await Job.find(filter)
      .populate('linkedResumeVersionId', 'title isMaster tailorMeta.matchScore updatedAt')
      .sort({ status: 1, order: 1, updatedAt: -1 })
      .lean();

    const jobIds = jobs.map((j) => j._id);
    const applications = await Application.find({
      userId: req.user.id,
      jobId: { $in: jobIds },
    }).lean();
    const appMap = new Map(applications.map((a) => [String(a.jobId), a]));

    let enriched = jobs.map((job) => {
      const app = appMap.get(String(job._id));
      const timeline = decryptApplicationHistory(app?.history || [], req.userDek);
      return decryptJobDoc(job, req.userDek, timeline);
    });

    if (req.query.q) {
      const needle = req.query.q.toLowerCase();
      enriched = enriched.filter((job) =>
        [job.company, job.title, job.location, job.source, job.notes]
          .filter(Boolean)
          .some((val) => val.toLowerCase().includes(needle))
      );
    }

    return sendSuccess(res, { jobs: enriched });
  })
);

router.post(
  '/',
  validate({ body: createJobSchema }),
  asyncHandler(async (req, res) => {
    const payload = { ...req.body };
    const overrideDuplicate = Boolean(payload.overrideDuplicate);
    delete payload.overrideDuplicate;

    if (payload.followUpDate === '') payload.followUpDate = null;
    if (payload.postedDate === '') payload.postedDate = null;
    if (payload.linkedResumeVersionId === '') payload.linkedResumeVersionId = null;

    if (!overrideDuplicate) {
      const existingDocs = await Job.find({ userId: req.user.id }).lean();
      const existingJobs = existingDocs.map((d) => decryptJobDoc(d, req.userDek));
      const matches = findDuplicateJobs({
        existingJobs,
        company: payload.company,
        title: payload.title,
        link: payload.link,
        jdText: payload.jdText,
      });
      if (matches.length > 0) {
        throw ApiError.conflict(
          'Possible duplicate job detected. Review the matching application or override to add anyway.',
          { matches },
          'DUPLICATE_JOB_WARNING'
        );
      }
    }

    if (payload.linkedResumeVersionId) {
      payload.linkedResumeVersionId = await verifyOwnedResume(
        req.user.id,
        payload.linkedResumeVersionId
      );
    }

    const existingCount = await Job.countDocuments({
      userId: req.user.id,
      status: payload.status,
    });

    const appliedAt = ['Applied', 'Interview', 'Offer'].includes(payload.status)
      ? new Date()
      : null;

    const encryptedFields = encryptJobFields(payload, req.userDek);

    const job = await Job.create({
      userId: req.user.id,
      company: payload.company,
      title: payload.title,
      source: payload.source,
      status: payload.status,
      followUpDate: payload.followUpDate || null,
      postedDate: payload.postedDate || null,
      salaryRangeText: payload.salaryRangeText || '',
      canonicalUrlHash: computeCanonicalUrlHash(payload.link || ''),
      jdFingerprint: computeJdFingerprint(payload.jdText || ''),
      matchScore: payload.matchScore ?? null,
      linkedResumeVersionId: payload.linkedResumeVersionId || null,
      emailStyleUsed: payload.emailStyleUsed || '',
      appliedAt,
      order: existingCount,
      ...encryptedFields,
    });

    const app = await Application.create({
      userId: req.user.id,
      jobId: job._id,
      currentStatus: job.status,
      history: [
        {
          fromStatus: null,
          toStatus: job.status,
          noteEncrypted: encryptHistoryNote(`Added to ${job.status}`, req.userDek),
          source: 'manual',
          changedAt: new Date(),
        },
      ],
    });

    // Automatically store encrypted posting snapshot on save/apply
    await createPostingSnapshot({
      userId: req.user.id,
      jobId: job._id,
      company: payload.company,
      title: payload.title,
      link: payload.link || '',
      jdText: payload.jdText || '',
      postedDate: payload.postedDate || null,
      trigger: payload.status === 'Applied' ? 'applied' : 'saved',
      dek: req.userDek,
    });

    const populated = await Job.findById(job._id)
      .populate('linkedResumeVersionId', 'title isMaster tailorMeta.matchScore updatedAt')
      .lean();

    const timeline = decryptApplicationHistory(app.history, req.userDek);
    return sendSuccess(
      res,
      { job: decryptJobDoc(populated, req.userDek, timeline) },
      201
    );
  })
);

router.get(
  '/:id',
  validate({ params: idParamSchema }),
  asyncHandler(async (req, res) => {
    const job = await Job.findOne({ _id: req.params.id, userId: req.user.id })
      .populate('linkedResumeVersionId', 'title isMaster tailorMeta.matchScore updatedAt')
      .lean();

    if (!job) {
      throw ApiError.notFound('Job not found.');
    }

    const app = await Application.findOne({ userId: req.user.id, jobId: job._id }).lean();
    const timeline = decryptApplicationHistory(app?.history || [], req.userDek);
    return sendSuccess(res, { job: decryptJobDoc(job, req.userDek, timeline) });
  })
);

router.get(
  '/:id/verdict',
  validate({ params: idParamSchema }),
  asyncHandler(async (req, res) => {
    const jobDoc = await Job.findOne({ _id: req.params.id, userId: req.user.id }).lean();
    if (!jobDoc) throw ApiError.notFound('Job not found.');

    const [profileDoc, masterDoc, dealbreakers] = await Promise.all([
      Profile.findOne({ userId: req.user.id }).lean(),
      Resume.findOne({ userId: req.user.id, isMaster: true }).lean(),
      DealbreakerConfig.findOne({ userId: req.user.id }).lean(),
    ]);

    const job = decryptJobDoc(jobDoc, req.userDek);
    const profile = decryptProfileDoc(profileDoc, req.userDek) || {};
    const masterResume = decryptResumeDoc(masterDoc, req.userDek);

    const verdict = evaluateShouldIApply({
      job,
      profile,
      masterResumeText: masterResume?.rawText || '',
      dealbreakers: dealbreakers || {},
    });

    return sendSuccess(res, verdict);
  })
);

router.get(
  '/:id/snapshots',
  validate({ params: idParamSchema }),
  asyncHandler(async (req, res) => {
    const jobDoc = await Job.findOne({ _id: req.params.id, userId: req.user.id }).lean();
    if (!jobDoc) throw ApiError.notFound('Job not found.');

    const docs = await JobSnapshot.find({ userId: req.user.id, jobId: req.params.id })
      .sort({ retrievedAt: -1 })
      .lean();

    const snapshots = docs.map((d) => decryptSnapshotDoc(d, req.userDek));
    const latestDiff =
      snapshots.length >= 2
        ? computeLineDiff(snapshots[1].jdText, snapshots[0].jdText)
        : null;

    return sendSuccess(res, { snapshots, latestDiff });
  })
);

router.post(
  '/:id/snapshots',
  validate({ params: idParamSchema, body: reSnapshotSchema }),
  asyncHandler(async (req, res) => {
    const jobDoc = await Job.findOne({ _id: req.params.id, userId: req.user.id }).lean();
    if (!jobDoc) throw ApiError.notFound('Job not found.');
    const job = decryptJobDoc(jobDoc, req.userDek);

    const snapshot = await createPostingSnapshot({
      userId: req.user.id,
      jobId: job._id,
      company: job.company,
      title: req.body.title || job.title,
      link: req.body.link !== undefined ? req.body.link : job.link,
      jdText: req.body.jdText !== undefined ? req.body.jdText : job.jdText,
      postedDate: req.body.postedDate || job.postedDate || null,
      trigger: 'manual',
      dek: req.userDek,
    });

    const docs = await JobSnapshot.find({ userId: req.user.id, jobId: req.params.id })
      .sort({ retrievedAt: -1 })
      .lean();
    const snapshots = docs.map((d) => decryptSnapshotDoc(d, req.userDek));
    const latestDiff =
      snapshots.length >= 2
        ? computeLineDiff(snapshots[1].jdText, snapshots[0].jdText)
        : null;

    return sendSuccess(res, { snapshot, snapshots, latestDiff }, 201);
  })
);

router.patch(
  '/:id',
  validate({ params: idParamSchema, body: updateJobSchema }),
  asyncHandler(async (req, res) => {
    const job = await Job.findOne({ _id: req.params.id, userId: req.user.id });
    if (!job) {
      throw ApiError.notFound('Job not found.');
    }

    const updates = { ...req.body };
    const statusNote = updates.statusNote;
    delete updates.statusNote;
    delete updates.overrideDuplicate;

    if (updates.followUpDate === '') updates.followUpDate = null;
    if (updates.postedDate === '') updates.postedDate = null;
    if (updates.linkedResumeVersionId === '') updates.linkedResumeVersionId = null;

    if (updates.linkedResumeVersionId) {
      updates.linkedResumeVersionId = await verifyOwnedResume(
        req.user.id,
        updates.linkedResumeVersionId
      );
    }

    const encryptedFields = encryptJobFields(updates, req.userDek);
    const plainAllowed = [
      'company',
      'title',
      'source',
      'status',
      'followUpDate',
      'postedDate',
      'salaryRangeText',
      'matchScore',
      'linkedResumeVersionId',
      'emailStyleUsed',
      'order',
    ];

    const previousStatus = job.status;
    for (const k of plainAllowed) {
      if (updates[k] !== undefined) {
        job[k] = updates[k];
      }
    }
    if (updates.link !== undefined) {
      job.canonicalUrlHash = computeCanonicalUrlHash(updates.link);
    }
    if (updates.jdText !== undefined) {
      job.jdFingerprint = computeJdFingerprint(updates.jdText);
    }
    Object.assign(job, encryptedFields);

    if (
      updates.status &&
      ['Applied', 'Interview', 'Offer'].includes(updates.status) &&
      !job.appliedAt
    ) {
      job.appliedAt = new Date();
    }

    await job.save();

    if (updates.status === 'Applied' && previousStatus !== 'Applied') {
      const decrypted = decryptJobDoc(job.toObject(), req.userDek);
      await createPostingSnapshot({
        userId: req.user.id,
        jobId: job._id,
        company: decrypted.company,
        title: decrypted.title,
        link: decrypted.link,
        jdText: decrypted.jdText,
        postedDate: decrypted.postedDate,
        trigger: 'applied',
        dek: req.userDek,
      });
    }

    let app = await Application.findOne({ userId: req.user.id, jobId: job._id });
    if (!app) {
      app = new Application({
        userId: req.user.id,
        jobId: job._id,
        currentStatus: job.status,
        history: [],
      });
    }

    if (updates.status && updates.status !== previousStatus) {
      app.currentStatus = updates.status;
      app.history.push({
        fromStatus: previousStatus,
        toStatus: updates.status,
        noteEncrypted: encryptHistoryNote(
          statusNote || `Moved from ${previousStatus} to ${updates.status}`,
          req.userDek
        ),
        source: 'manual',
        changedAt: new Date(),
      });
      await app.save();
    } else if (statusNote) {
      app.history.push({
        fromStatus: job.status,
        toStatus: job.status,
        noteEncrypted: encryptHistoryNote(statusNote, req.userDek),
        source: 'manual',
        changedAt: new Date(),
      });
      await app.save();
    }

    const populated = await Job.findById(job._id)
      .populate('linkedResumeVersionId', 'title isMaster tailorMeta.matchScore updatedAt')
      .lean();

    const timeline = decryptApplicationHistory(app.history, req.userDek);
    return sendSuccess(res, { job: decryptJobDoc(populated, req.userDek, timeline) });
  })
);

router.patch(
  '/:id/move',
  validate({ params: idParamSchema, body: moveJobSchema }),
  asyncHandler(async (req, res) => {
    const job = await Job.findOne({ _id: req.params.id, userId: req.user.id });
    if (!job) {
      throw ApiError.notFound('Job not found.');
    }

    const previousStatus = job.status;
    const { status, order, note } = req.body;

    job.status = status;
    if (order !== undefined) {
      job.order = order;
    }
    if (['Applied', 'Interview', 'Offer'].includes(status) && !job.appliedAt) {
      job.appliedAt = new Date();
    }
    await job.save();

    if (status === 'Applied' && previousStatus !== 'Applied') {
      const decrypted = decryptJobDoc(job.toObject(), req.userDek);
      await createPostingSnapshot({
        userId: req.user.id,
        jobId: job._id,
        company: decrypted.company,
        title: decrypted.title,
        link: decrypted.link,
        jdText: decrypted.jdText,
        postedDate: decrypted.postedDate,
        trigger: 'applied',
        dek: req.userDek,
      });
    }

    let app = await Application.findOne({ userId: req.user.id, jobId: job._id });
    if (!app) {
      app = new Application({
        userId: req.user.id,
        jobId: job._id,
        currentStatus: status,
        history: [],
      });
    }

    if (status !== previousStatus) {
      app.currentStatus = status;
      app.history.push({
        fromStatus: previousStatus,
        toStatus: status,
        noteEncrypted: encryptHistoryNote(
          note || `Moved from ${previousStatus} to ${status}`,
          req.userDek
        ),
        source: 'kanban',
        changedAt: new Date(),
      });
      await app.save();
    }

    const populated = await Job.findById(job._id)
      .populate('linkedResumeVersionId', 'title isMaster tailorMeta.matchScore updatedAt')
      .lean();

    const timeline = decryptApplicationHistory(app.history, req.userDek);
    return sendSuccess(res, { job: decryptJobDoc(populated, req.userDek, timeline) });
  })
);

router.delete(
  '/:id',
  validate({ params: idParamSchema }),
  asyncHandler(async (req, res) => {
    const deleted = await Job.findOneAndDelete({
      _id: req.params.id,
      userId: req.user.id,
    }).lean();

    if (!deleted) {
      throw ApiError.notFound('Job not found.');
    }

    await Promise.all([
      Application.deleteOne({ userId: req.user.id, jobId: deleted._id }),
      JobSnapshot.deleteMany({ userId: req.user.id, jobId: deleted._id }),
    ]);

    return sendSuccess(res, { deletedId: req.params.id });
  })
);

export default router;
