import express from 'express';
import mongoose from 'mongoose';
import { z } from 'zod';
import { Application } from '../../models/Application.js';
import { Job, JOB_STATUSES } from '../../models/Job.js';
import { requireAuth } from '../../middleware/auth.js';
import { validate } from '../../middleware/validate.js';
import { ApiError } from '../../utils/apiError.js';
import { asyncHandler, sendSuccess } from '../../utils/apiResponse.js';
import { decryptApplicationDoc, encryptHistoryNote } from '../../services/fieldCrypto.js';

const router = express.Router();
router.use(requireAuth);

const jobIdParamSchema = z.object({
  jobId: z.string().refine((v) => mongoose.isValidObjectId(v), { message: 'Invalid job ID' }),
});

const timelineEventSchema = z.object({
  note: z.string().trim().min(1, 'Note is required').max(1000),
  toStatus: z.enum(JOB_STATUSES).optional(),
});

router.get(
  '/',
  asyncHandler(async (req, res) => {
    const docs = await Application.find({ userId: req.user.id })
      .populate('jobId', 'company title status followUpDate appliedAt')
      .sort({ updatedAt: -1 })
      .lean();

    const applications = docs.map((d) => decryptApplicationDoc(d, req.userDek));
    return sendSuccess(res, { applications });
  })
);

router.get(
  '/:jobId',
  validate({ params: jobIdParamSchema }),
  asyncHandler(async (req, res) => {
    const doc = await Application.findOne({
      userId: req.user.id,
      jobId: req.params.jobId,
    })
      .populate('jobId', 'company title status followUpDate appliedAt')
      .lean();

    if (!doc) {
      throw ApiError.notFound('Application record not found for this job.');
    }
    return sendSuccess(res, { application: decryptApplicationDoc(doc, req.userDek) });
  })
);

router.post(
  '/:jobId/timeline',
  validate({ params: jobIdParamSchema, body: timelineEventSchema }),
  asyncHandler(async (req, res) => {
    const job = await Job.findOne({ _id: req.params.jobId, userId: req.user.id });
    if (!job) {
      throw ApiError.notFound('Job not found.');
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

    const fromStatus = job.status;
    const toStatus = req.body.toStatus || job.status;

    if (toStatus !== job.status) {
      job.status = toStatus;
      if (['Applied', 'Interview', 'Offer'].includes(toStatus) && !job.appliedAt) {
        job.appliedAt = new Date();
      }
      await job.save();
    }

    app.currentStatus = toStatus;
    app.history.push({
      fromStatus,
      toStatus,
      noteEncrypted: encryptHistoryNote(req.body.note, req.userDek),
      source: 'manual',
      changedAt: new Date(),
    });
    await app.save();

    return sendSuccess(
      res,
      { application: decryptApplicationDoc(app.toObject(), req.userDek) },
      201
    );
  })
);

export default router;
