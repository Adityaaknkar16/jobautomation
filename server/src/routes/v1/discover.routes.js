import express from 'express';
import mongoose from 'mongoose';
import { z } from 'zod';
import { DiscoveredJob } from '../../models/DiscoveredJob.js';
import { Job } from '../../models/Job.js';
import { Application } from '../../models/Application.js';
import { requireAuth } from '../../middleware/auth.js';
import { validate } from '../../middleware/validate.js';
import { ApiError } from '../../utils/apiError.js';
import { asyncHandler, sendSuccess } from '../../utils/apiResponse.js';
import {
  decryptDiscoveredJobDoc,
  decryptJobDoc,
  encryptHistoryNote,
  encryptJobFields,
} from '../../services/fieldCrypto.js';
import {
  balanceJobsAcrossPlatforms,
  quickSearchPublicJobs,
  rescoreInboxForUser,
  runDiscoveryForUser,
} from '../../services/jobDiscovery.js';
import { SOURCE_PLATFORMS } from '../../models/Source.js';
import { createPostingSnapshot } from '../../services/postingSnapshot.js';

const router = express.Router();
router.use(requireAuth);

const runSchema = z.object({
  sourceIds: z
    .array(z.string().refine((v) => mongoose.isValidObjectId(v)))
    .max(50)
    .optional(),
  includeStarterPresets: z.boolean().optional().default(false),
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
      ])
    )
    .max(9)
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
  atsPlatform: z.union([z.literal(''), z.enum(['greenhouse', 'lever', 'ashby', 'workable'])]).optional().default(''),
  companySlug: z.string().trim().max(200).optional().default(''),
  workMode: z.enum(['all', 'remote', 'wfo', 'hybrid']).optional().default('all'),
  jobType: z.enum(['all', 'full_time', 'internship', 'contract']).optional().default('all'),
  region: z.enum(['all', 'india', 'worldwide', 'other_countries']).optional().default('all'),
  includeGlobalStarterBoards: z.boolean().optional().default(false),
});

const idParamSchema = z.object({
  id: z.string().refine((v) => mongoose.isValidObjectId(v), {
    message: 'Invalid discovered job ID',
  }),
});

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

router.get(
  '/inbox',
  asyncHandler(async (req, res) => {
    const statusParam = req.query.status;
    const platformParam = String(req.query.platform || '').trim();
    const workModeParam = String(req.query.workMode || '').trim();
    const jobTypeParam = String(req.query.jobType || '').trim();
    const regionParam = String(req.query.region || '').trim();

    const filter = { userId: req.user.id };
    if (!statusParam || statusParam === 'new') {
      filter.status = 'new';
    } else if (['saved', 'dismissed'].includes(statusParam)) {
      filter.status = statusParam;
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

    const activePlatform =
      platformParam && platformParam !== 'all' && SOURCE_PLATFORMS.includes(platformParam)
        ? platformParam
        : '';
    const activeWorkMode = ['remote', 'wfo', 'hybrid'].includes(workModeParam)
      ? workModeParam
      : '';
    const activeJobType = ['full_time', 'internship', 'contract'].includes(jobTypeParam)
      ? jobTypeParam
      : '';
    const activeRegion = ['india', 'worldwide', 'other_countries'].includes(regionParam)
      ? regionParam
      : '';

    const andClauses = [];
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
      ...(andClauses.length > 0 ? { $and: andClauses } : {}),
    };

    const hasTaxonomyFilter = Boolean(activeWorkMode || activeJobType || activeRegion);
    let docs;
    const platformsPresent = Object.keys(platformCounts);
    if (activePlatform || platformsPresent.length <= 1) {
      docs = await DiscoveredJob.find(queryFilter)
        .sort({ matchScore: -1, discoveredAt: -1 })
        .limit(200)
        .lean();
    } else if (hasTaxonomyFilter) {
      const filteredDocs = await DiscoveredJob.find(queryFilter)
        .sort({ matchScore: -1, discoveredAt: -1 })
        .limit(400)
        .lean();
      const byPlatform = new Map();
      for (const doc of filteredDocs) {
        const pf = doc.platform || 'other';
        if (!byPlatform.has(pf)) byPlatform.set(pf, []);
        byPlatform.get(pf).push(doc);
      }
      docs = balanceJobsAcrossPlatforms(Array.from(byPlatform.values()), 200);
    } else {
      const perPlatformQuota = Math.max(25, Math.ceil(200 / platformsPresent.length));
      const buckets = await Promise.all(
        platformsPresent.map((pf) =>
          DiscoveredJob.find({ ...queryFilter, platform: pf })
            .sort({ matchScore: -1, discoveredAt: -1 })
            .limit(perPlatformQuota)
            .lean()
        )
      );
      docs = balanceJobsAcrossPlatforms(buckets, 200);
    }

    const backfillOps = [];
    const jobs = [];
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
      jobs.push(dec);
    }

    if (backfillOps.length > 0) {
      DiscoveredJob.bulkWrite(backfillOps, { ordered: false }).catch(() => {});
    }

    return sendSuccess(res, {
      jobs,
      platformCounts,
      regionCounts,
      workModeCounts,
      jobTypeCounts,
      totalCount,
    });
  })
);

router.post(
  '/inbox/:id/save',
  validate({ params: idParamSchema }),
  asyncHandler(async (req, res) => {
    const doc = await DiscoveredJob.findOne({ _id: req.params.id, userId: req.user.id });
    if (!doc) throw ApiError.notFound('Discovered job not found.');

    const decoded = decryptDiscoveredJobDoc(doc.toObject(), req.userDek);

    if (doc.savedJobId) {
      const existing = await Job.findOne({ _id: doc.savedJobId, userId: req.user.id }).lean();
      if (existing) {
        return sendSuccess(res, {
          job: decryptJobDoc(existing, req.userDek),
          discoveredJob: decoded,
        });
      }
    }

    const encrypted = encryptJobFields(
      {
        link: decoded.link,
        location: decoded.location,
        jdText: decoded.description,
        notes: `Imported from ${decoded.platform} inbox (${decoded.verdict}: ${decoded.verdictReasons.join('; ')})`,
      },
      req.userDek
    );

    const job = await Job.create({
      userId: req.user.id,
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
      userId: req.user.id,
      jobId: job._id,
      currentStatus: 'Saved',
      history: [
        {
          fromStatus: null,
          toStatus: 'Saved',
          noteEncrypted: encryptHistoryNote(`Saved from ${decoded.platform} Jobs Inbox`, req.userDek),
          source: 'manual',
          changedAt: new Date(),
        },
      ],
    });

    await createPostingSnapshot({
      userId: req.user.id,
      jobId: job._id,
      company: decoded.company,
      title: decoded.title,
      link: decoded.link,
      jdText: decoded.description,
      postedDate: decoded.postedDate,
      trigger: 'saved',
      dek: req.userDek,
    });

    doc.status = 'saved';
    doc.savedJobId = job._id;
    await doc.save();

    return sendSuccess(
      res,
      {
        job: decryptJobDoc(job.toObject(), req.userDek),
        discoveredJob: decryptDiscoveredJobDoc(doc.toObject(), req.userDek),
      },
      201
    );
  })
);

router.post(
  '/inbox/:id/dismiss',
  validate({ params: idParamSchema }),
  asyncHandler(async (req, res) => {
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

export default router;
