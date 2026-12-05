import express from 'express';
import mongoose from 'mongoose';
import { z } from 'zod';
import {
  MOCK_DIFFICULTIES,
  MOCK_ROUND_TYPES,
  MockInterviewSession,
} from '../../models/MockInterviewSession.js';
import { Job } from '../../models/Job.js';
import { Profile } from '../../models/Profile.js';
import { Resume } from '../../models/Resume.js';
import { requireAuth } from '../../middleware/auth.js';
import { validate } from '../../middleware/validate.js';
import { aiLimiter } from '../../middleware/rateLimit.js';
import { ApiError } from '../../utils/apiError.js';
import { asyncHandler, sendSuccess } from '../../utils/apiResponse.js';
import {
  decryptJobDoc,
  decryptMockSessionDoc,
  decryptProfileDoc,
  decryptResumeDoc,
  encryptMockSessionFields,
} from '../../services/fieldCrypto.js';
import {
  respondOrEvaluateMockWithAI,
  startMockInterviewWithAI,
} from '../../services/mockInterviewService.js';

const router = express.Router();
router.use(requireAuth);

const optionalObjectId = z
  .union([
    z.null(),
    z.literal(''),
    z.string().refine((v) => mongoose.isValidObjectId(v), { message: 'Invalid ObjectId' }),
  ])
  .optional();

const startSchema = z.object({
  jobId: optionalObjectId,
  company: z.string().trim().max(160).optional().default(''),
  role: z.string().trim().max(200).optional().default(''),
  roundType: z.enum(MOCK_ROUND_TYPES).optional().default('technical'),
  difficulty: z.enum(MOCK_DIFFICULTIES).optional().default('mid'),
  jdText: z.string().max(100000).optional().default(''),
  provider: z.union([z.literal(''), z.enum(['openrouter', 'gemini'])]).optional().default(''),
  model: z.string().trim().max(120).optional().default(''),
});

const messageSchema = z.object({
  message: z.string().trim().max(8000).optional().default(''),
  finishNow: z.boolean().optional().default(false),
  provider: z.union([z.literal(''), z.enum(['openrouter', 'gemini'])]).optional().default(''),
  model: z.string().trim().max(120).optional().default(''),
});

const idParamSchema = z.object({
  id: z.string().refine((v) => mongoose.isValidObjectId(v), { message: 'Invalid session ID' }),
});

router.get(
  '/',
  asyncHandler(async (req, res) => {
    const docs = await MockInterviewSession.find({ userId: req.user.id })
      .sort({ createdAt: -1 })
      .limit(30)
      .lean();
    return sendSuccess(res, {
      sessions: docs.map((d) => decryptMockSessionDoc(d, req.userDek)),
    });
  })
);

router.post(
  '/start',
  aiLimiter,
  validate({ body: startSchema }),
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

    const started = await startMockInterviewWithAI({
      userId: req.user.id,
      userDek: req.userDek,
      privacyMode: req.user.privacyMode,
      profile,
      masterResumeText: masterResume?.rawText || '',
      company,
      role,
      roundType: req.body.roundType,
      difficulty: req.body.difficulty,
      jdText,
      provider: req.body.provider,
      model: req.body.model,
    });

    const transcript = [
      {
        role: 'interviewer',
        content: started.openingMessage,
        timestamp: new Date().toISOString(),
      },
    ];

    const created = await MockInterviewSession.create({
      userId: req.user.id,
      jobId: req.body.jobId || null,
      company,
      role,
      roundType: req.body.roundType,
      difficulty: req.body.difficulty,
      status: 'in_progress',
      provider: started.provider,
      model: started.model,
      ...encryptMockSessionFields({ transcript }, req.userDek),
    });

    return sendSuccess(
      res,
      { session: decryptMockSessionDoc(created.toObject(), req.userDek) },
      201
    );
  })
);

router.post(
  '/:id/message',
  aiLimiter,
  validate({ params: idParamSchema, body: messageSchema }),
  asyncHandler(async (req, res) => {
    const doc = await MockInterviewSession.findOne({ _id: req.params.id, userId: req.user.id });
    if (!doc) throw ApiError.notFound('Mock interview session not found.');
    if (doc.status === 'completed') {
      throw ApiError.badRequest('This mock interview session is already completed.');
    }

    const decoded = decryptMockSessionDoc(doc.toObject(), req.userDek);
    const transcript = [...(decoded.transcript || [])];
    if (req.body.message) {
      transcript.push({
        role: 'candidate',
        content: req.body.message,
        timestamp: new Date().toISOString(),
      });
    } else if (!req.body.finishNow) {
      throw ApiError.badRequest('Please enter an answer or finish the interview.');
    }

    let jdText = '';
    if (doc.jobId) {
      const jobDoc = await Job.findOne({ _id: doc.jobId, userId: req.user.id }).lean();
      if (jobDoc) jdText = decryptJobDoc(jobDoc, req.userDek).jdText || '';
    }

    const [profileDoc, masterDoc] = await Promise.all([
      Profile.findOne({ userId: req.user.id }).lean(),
      Resume.findOne({ userId: req.user.id, isMaster: true }).lean(),
    ]);
    const profile = decryptProfileDoc(profileDoc, req.userDek) || {};
    const masterResume = decryptResumeDoc(masterDoc, req.userDek);

    const turnRes = await respondOrEvaluateMockWithAI({
      userId: req.user.id,
      userDek: req.userDek,
      privacyMode: req.user.privacyMode,
      profile,
      masterResumeText: masterResume?.rawText || '',
      company: doc.company,
      role: doc.role,
      roundType: doc.roundType,
      difficulty: doc.difficulty,
      jdText,
      transcript,
      finishNow: req.body.finishNow,
      provider: req.body.provider || doc.provider,
      model: req.body.model || doc.model,
    });

    if (!turnRes.completed && turnRes.interviewerReply) {
      transcript.push({
        role: 'interviewer',
        content: turnRes.interviewerReply,
        timestamp: new Date().toISOString(),
      });
    }

    const encrypted = encryptMockSessionFields(
      {
        transcript,
        feedback: turnRes.completed ? turnRes.feedback : undefined,
      },
      req.userDek
    );

    doc.transcriptEncrypted = encrypted.transcriptEncrypted;
    if (turnRes.completed && turnRes.feedback) {
      doc.feedbackEncrypted = encrypted.feedbackEncrypted;
      doc.status = 'completed';
      doc.overallScore = turnRes.feedback.overallScore;
    }
    await doc.save();

    return sendSuccess(res, {
      session: decryptMockSessionDoc(doc.toObject(), req.userDek),
    });
  })
);

router.delete(
  '/:id',
  validate({ params: idParamSchema }),
  asyncHandler(async (req, res) => {
    const deleted = await MockInterviewSession.findOneAndDelete({
      _id: req.params.id,
      userId: req.user.id,
    }).lean();
    if (!deleted) throw ApiError.notFound('Mock interview session not found.');
    return sendSuccess(res, { deletedId: req.params.id });
  })
);

export default router;
