import express from 'express';
import mongoose from 'mongoose';
import { z } from 'zod';
import { InterviewPrep, PREP_ROUND_TYPES } from '../../models/InterviewPrep.js';
import { Job } from '../../models/Job.js';
import { Profile } from '../../models/Profile.js';
import { Resume } from '../../models/Resume.js';
import { requireAuth } from '../../middleware/auth.js';
import { validate } from '../../middleware/validate.js';
import { aiLimiter } from '../../middleware/rateLimit.js';
import { ApiError } from '../../utils/apiError.js';
import { asyncHandler, sendSuccess } from '../../utils/apiResponse.js';
import {
  decryptInterviewPrepDoc,
  decryptJobDoc,
  decryptProfileDoc,
  decryptResumeDoc,
  encryptInterviewPrepFields,
} from '../../services/fieldCrypto.js';
import {
  buildBaselinePrepKit,
  generateInterviewPrepKitWithAI,
} from '../../services/interviewPrepService.js';

const router = express.Router();
router.use(requireAuth);

const optionalObjectId = z
  .union([
    z.null(),
    z.literal(''),
    z.string().refine((v) => mongoose.isValidObjectId(v), { message: 'Invalid ObjectId' }),
  ])
  .optional();

const generatePrepSchema = z.object({
  jobId: optionalObjectId,
  company: z.string().trim().max(160).optional().default(''),
  role: z.string().trim().max(200).optional().default(''),
  roundType: z.enum(PREP_ROUND_TYPES).optional().default('technical'),
  jdText: z.string().max(100000).optional().default(''),
  customFocus: z.string().trim().max(500).optional().default(''),
  useAi: z.boolean().optional().default(true),
  provider: z.union([z.literal(''), z.enum(['openrouter', 'gemini'])]).optional().default(''),
  model: z.string().trim().max(120).optional().default(''),
});

const idParamSchema = z.object({
  id: z.string().refine((v) => mongoose.isValidObjectId(v), { message: 'Invalid prep ID' }),
});

router.get(
  '/',
  asyncHandler(async (req, res) => {
    const docs = await InterviewPrep.find({ userId: req.user.id })
      .sort({ createdAt: -1 })
      .limit(50)
      .lean();
    return sendSuccess(res, {
      preps: docs.map((d) => decryptInterviewPrepDoc(d, req.userDek)),
    });
  })
);

router.post(
  '/generate',
  aiLimiter,
  validate({ body: generatePrepSchema }),
  asyncHandler(async (req, res) => {
    let company = req.body.company;
    let role = req.body.role;
    let jdText = req.body.jdText;

    if (req.body.jobId) {
      const jobDoc = await Job.findOne({ _id: req.body.jobId, userId: req.user.id }).lean();
      if (!jobDoc) throw ApiError.notFound('Target job not found.');
      const job = decryptJobDoc(jobDoc, req.userDek);
      company = company || job.company;
      role = role || job.title;
      jdText = jdText || job.jdText;
    }

    if (!company || !role) {
      throw ApiError.badRequest('Company and role are required (or pick a tracked job).');
    }

    const [profileDoc, masterDoc] = await Promise.all([
      Profile.findOne({ userId: req.user.id }).lean(),
      Resume.findOne({ userId: req.user.id, isMaster: true }).lean(),
    ]);
    const profile = decryptProfileDoc(profileDoc, req.userDek) || {};
    const masterResume = decryptResumeDoc(masterDoc, req.userDek);

    let prepKit;
    let provider = 'local';
    let model = 'deterministic';

    if (req.body.useAi) {
      const aiOut = await generateInterviewPrepKitWithAI({
        userId: req.user.id,
        userDek: req.userDek,
        privacyMode: req.user.privacyMode,
        profile,
        masterResumeText: masterResume?.rawText || '',
        company,
        role,
        roundType: req.body.roundType,
        jdText,
        customFocus: req.body.customFocus,
        provider: req.body.provider,
        model: req.body.model,
      });
      prepKit = aiOut.prepKit;
      provider = aiOut.provider;
      model = aiOut.model;
    } else {
      prepKit = buildBaselinePrepKit({
        company,
        role,
        roundType: req.body.roundType,
        jdText,
        masterResumeText: masterResume?.rawText || '',
        profile,
      });
    }

    const encrypted = encryptInterviewPrepFields(prepKit, req.userDek);
    const created = await InterviewPrep.create({
      userId: req.user.id,
      jobId: req.body.jobId || null,
      company,
      role,
      roundType: req.body.roundType,
      provider,
      model,
      ...encrypted,
    });

    return sendSuccess(
      res,
      { prep: decryptInterviewPrepDoc(created.toObject(), req.userDek) },
      201
    );
  })
);

router.delete(
  '/:id',
  validate({ params: idParamSchema }),
  asyncHandler(async (req, res) => {
    const deleted = await InterviewPrep.findOneAndDelete({
      _id: req.params.id,
      userId: req.user.id,
    }).lean();
    if (!deleted) throw ApiError.notFound('Interview prep kit not found.');
    return sendSuccess(res, { deletedId: req.params.id });
  })
);

export default router;
