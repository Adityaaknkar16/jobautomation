import express from 'express';
import mongoose from 'mongoose';
import { z } from 'zod';
import { DEBRIEF_OUTCOMES, InterviewDebrief } from '../../models/InterviewDebrief.js';
import { Job } from '../../models/Job.js';
import { Profile } from '../../models/Profile.js';
import { requireAuth } from '../../middleware/auth.js';
import { validate } from '../../middleware/validate.js';
import { aiLimiter } from '../../middleware/rateLimit.js';
import { ApiError } from '../../utils/apiError.js';
import { asyncHandler, sendSuccess } from '../../utils/apiResponse.js';
import {
  decryptDebriefDoc,
  decryptProfileDoc,
  encryptDebriefFields,
} from '../../services/fieldCrypto.js';
import { generateDebriefFollowUpWithAI } from '../../services/mockInterviewService.js';

const router = express.Router();
router.use(requireAuth);

const optionalObjectId = z
  .union([
    z.null(),
    z.literal(''),
    z.string().refine((v) => mongoose.isValidObjectId(v), { message: 'Invalid ObjectId' }),
  ])
  .optional();

const debriefBodySchema = z.object({
  jobId: optionalObjectId,
  company: z.string().trim().min(1, 'Company is required').max(160),
  role: z.string().trim().min(1, 'Role is required').max(200),
  roundName: z.string().trim().max(120).optional().default('Technical Round'),
  interviewDate: z.union([z.null(), z.literal(''), z.coerce.date()]).optional(),
  outcome: z.enum(DEBRIEF_OUTCOMES).optional().default('pending'),
  confidenceRating: z.coerce.number().int().min(1).max(5).optional().default(3),
  interviewers: z.array(z.string().trim().min(1).max(120)).max(20).optional().default([]),
  questionsAsked: z.array(z.string().trim().min(1).max(1000)).max(40).optional().default([]),
  wentWell: z.string().max(15000).optional().default(''),
  toImprove: z.string().max(15000).optional().default(''),
  notes: z.string().max(25000).optional().default(''),
  followUpDraft: z.string().max(15000).optional().default(''),
});

const debriefPatchSchema = debriefBodySchema.partial();

const idParamSchema = z.object({
  id: z.string().refine((v) => mongoose.isValidObjectId(v), { message: 'Invalid debrief ID' }),
});

router.get(
  '/',
  asyncHandler(async (req, res) => {
    const docs = await InterviewDebrief.find({ userId: req.user.id })
      .sort({ interviewDate: -1, createdAt: -1 })
      .limit(100)
      .lean();

    let debriefs = docs.map((d) => decryptDebriefDoc(d, req.userDek));
    const q = String(req.query.q || '').trim().toLowerCase();
    if (q) {
      debriefs = debriefs.filter((item) =>
        [
          item.company,
          item.role,
          item.roundName,
          item.wentWell,
          item.toImprove,
          item.notes,
          ...(item.questionsAsked || []),
        ]
          .filter(Boolean)
          .some((val) => val.toLowerCase().includes(q))
      );
    }

    const questionBank = [];
    for (const d of debriefs) {
      for (const question of d.questionsAsked || []) {
        questionBank.push({
          debriefId: d._id,
          company: d.company,
          role: d.role,
          roundName: d.roundName,
          interviewDate: d.interviewDate,
          question,
        });
      }
    }

    return sendSuccess(res, { debriefs, questionBank });
  })
);

router.post(
  '/',
  validate({ body: debriefBodySchema }),
  asyncHandler(async (req, res) => {
    if (req.body.jobId) {
      const exists = await Job.findOne({ _id: req.body.jobId, userId: req.user.id }).lean();
      if (!exists) throw ApiError.notFound('Linked job not found.');
    }

    const encrypted = encryptDebriefFields(req.body, req.userDek);
    const created = await InterviewDebrief.create({
      userId: req.user.id,
      jobId: req.body.jobId || null,
      company: req.body.company,
      role: req.body.role,
      roundName: req.body.roundName,
      interviewDate: req.body.interviewDate || new Date(),
      outcome: req.body.outcome,
      confidenceRating: req.body.confidenceRating,
      ...encrypted,
    });

    return sendSuccess(res, { debrief: decryptDebriefDoc(created.toObject(), req.userDek) }, 201);
  })
);

router.patch(
  '/:id',
  validate({ params: idParamSchema, body: debriefPatchSchema }),
  asyncHandler(async (req, res) => {
    const encrypted = encryptDebriefFields(req.body, req.userDek);
    const plain = {};
    for (const k of ['company', 'role', 'roundName', 'interviewDate', 'outcome', 'confidenceRating']) {
      if (req.body[k] !== undefined) plain[k] = req.body[k];
    }

    const updates = { ...plain, ...encrypted };
    const updated =
      Object.keys(updates).length > 0
        ? await InterviewDebrief.findOneAndUpdate(
            { _id: req.params.id, userId: req.user.id },
            { $set: updates },
            { new: true, runValidators: true }
          ).lean()
        : await InterviewDebrief.findOne({ _id: req.params.id, userId: req.user.id }).lean();

    if (!updated) throw ApiError.notFound('Interview debrief not found.');
    return sendSuccess(res, { debrief: decryptDebriefDoc(updated, req.userDek) });
  })
);

router.post(
  '/:id/follow-up',
  aiLimiter,
  validate({ params: idParamSchema }),
  asyncHandler(async (req, res) => {
    const doc = await InterviewDebrief.findOne({ _id: req.params.id, userId: req.user.id });
    if (!doc) throw ApiError.notFound('Interview debrief not found.');

    const profileDoc = await Profile.findOne({ userId: req.user.id }).lean();
    const profile = decryptProfileDoc(profileDoc, req.userDek) || {};
    const decoded = decryptDebriefDoc(doc.toObject(), req.userDek);

    const draftRes = await generateDebriefFollowUpWithAI({
      userId: req.user.id,
      userDek: req.userDek,
      privacyMode: req.user.privacyMode,
      profile,
      debrief: decoded,
    });

    const enc = encryptDebriefFields({ followUpDraft: draftRes.followUpDraft }, req.userDek);
    doc.followUpDraftEncrypted = enc.followUpDraftEncrypted;
    await doc.save();

    return sendSuccess(res, {
      debrief: decryptDebriefDoc(doc.toObject(), req.userDek),
      privacyModeApplied: draftRes.privacyModeApplied,
    });
  })
);

router.delete(
  '/:id',
  validate({ params: idParamSchema }),
  asyncHandler(async (req, res) => {
    const deleted = await InterviewDebrief.findOneAndDelete({
      _id: req.params.id,
      userId: req.user.id,
    }).lean();
    if (!deleted) throw ApiError.notFound('Interview debrief not found.');
    return sendSuccess(res, { deletedId: req.params.id });
  })
);

export default router;
