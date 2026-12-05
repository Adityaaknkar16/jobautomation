import express from 'express';
import mongoose from 'mongoose';
import { z } from 'zod';
import { Profile } from '../../models/Profile.js';
import { User } from '../../models/User.js';
import { SavedAnswer } from '../../models/SavedAnswer.js';
import { AnswerHistory } from '../../models/AnswerHistory.js';
import { DealbreakerConfig } from '../../models/DealbreakerConfig.js';
import { requireAuth } from '../../middleware/auth.js';
import { validate } from '../../middleware/validate.js';
import { ApiError } from '../../utils/apiError.js';
import { asyncHandler, sendSuccess } from '../../utils/apiResponse.js';
import { encryptField } from '../../utils/encryption.js';
import {
  decryptAnswerHistoryDoc,
  decryptProfileDoc,
  decryptSavedAnswerDoc,
  encryptAnswerHistoryFields,
  encryptProfileFields,
  encryptSavedAnswerFields,
} from '../../services/fieldCrypto.js';
import {
  detectAnswerConflicts,
  inferConceptKey,
} from '../../services/answerHistoryService.js';

const router = express.Router();
router.use(requireAuth);

const safeUrlSchema = z
  .string()
  .trim()
  .max(500)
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
    { message: 'Must be a valid http:// or https:// URL' }
  );

const profileUpdateSchema = z.object({
  name: z.string().trim().max(120).optional(),
  email: z.union([z.literal(''), z.string().trim().email().toLowerCase()]).optional(),
  phone: z.string().trim().max(40).optional(),
  city: z.string().trim().max(100).optional(),
  state: z.string().trim().max(100).optional(),
  country: z.string().trim().max(100).optional(),
  pin: z.string().trim().max(24).optional(),
  linkedin: safeUrlSchema.optional(),
  github: safeUrlSchema.optional(),
  portfolio: safeUrlSchema.optional(),
  currentCompany: z.string().trim().max(160).optional(),
  currentTitle: z.string().trim().max(160).optional(),
  totalExperience: z.coerce.number().min(0).max(60).optional(),
  noticePeriod: z.string().trim().max(80).optional(),
  currentCTC: z.string().trim().max(80).optional(),
  expectedCTC: z.string().trim().max(80).optional(),
  education: z.string().trim().max(240).optional(),
  college: z.string().trim().max(200).optional(),
  graduationYear: z
    .union([z.null(), z.literal(''), z.coerce.number().int().min(1950).max(2040)])
    .optional(),
  skills: z.array(z.string().trim().min(1).max(60)).max(100).optional(),
  willingToRelocate: z.boolean().optional(),
  workAuthorization: z.string().trim().max(160).optional(),
});

const savedAnswerBodySchema = z.object({
  keyword: z.string().trim().min(1, 'Keyword is required').max(120),
  aliases: z.array(z.string().trim().min(1).max(120)).max(20).optional().default([]),
  answer: z.string().trim().min(1, 'Answer is required').max(4000),
  category: z.string().trim().max(60).optional().default('general'),
});

const answerHistoryBodySchema = z.object({
  question: z.string().trim().min(1, 'Question is required').max(500),
  answer: z.string().trim().min(1, 'Answer is required').max(4000),
  company: z.string().trim().max(160).optional().default(''),
  jobId: z
    .union([
      z.null(),
      z.literal(''),
      z.string().refine((v) => mongoose.isValidObjectId(v), { message: 'Invalid jobId' }),
    ])
    .optional(),
  source: z.enum(['manual', 'extension']).optional().default('manual'),
  answeredAt: z.coerce.date().optional(),
});

const dealbreakersSchema = z.object({
  minSalaryAnnual: z.coerce.number().min(0).optional(),
  salaryCurrency: z.string().trim().max(12).optional(),
  allowedLocations: z.array(z.string().trim().min(1).max(100)).max(50).optional(),
  excludedCompanies: z.array(z.string().trim().min(1).max(120)).max(100).optional(),
  excludedKeywords: z.array(z.string().trim().min(1).max(100)).max(100).optional(),
  maxExperienceGapYears: z.coerce.number().min(0).max(20).optional(),
  weights: z
    .object({
      skills: z.coerce.number().min(0).max(100).optional(),
      experience: z.coerce.number().min(0).max(100).optional(),
      salary: z.coerce.number().min(0).max(100).optional(),
      location: z.coerce.number().min(0).max(100).optional(),
      quality: z.coerce.number().min(0).max(100).optional(),
    })
    .optional(),
});

const idParamSchema = z.object({
  id: z.string().refine((v) => mongoose.isValidObjectId(v), { message: 'Invalid ID' }),
});

router.get(
  '/',
  asyncHandler(async (req, res) => {
    let profile = await Profile.findOne({ userId: req.user.id }).lean();
    if (!profile) {
      const created = await Profile.create({
        userId: req.user.id,
        name: req.user.name,
        emailEncrypted: encryptField(req.user.email, req.userDek),
      });
      profile = created.toObject();
    }
    return sendSuccess(res, { profile: decryptProfileDoc(profile, req.userDek) });
  })
);

router.put(
  '/',
  validate({ body: profileUpdateSchema }),
  asyncHandler(async (req, res) => {
    const plainUpdates = {};
    const plainKeys = [
      'name',
      'currentCompany',
      'currentTitle',
      'totalExperience',
      'noticePeriod',
      'education',
      'college',
      'graduationYear',
      'skills',
      'willingToRelocate',
    ];

    for (const key of plainKeys) {
      if (req.body[key] !== undefined) {
        plainUpdates[key] = req.body[key];
      }
    }

    if (plainUpdates.graduationYear === '') {
      plainUpdates.graduationYear = null;
    }
    if (Array.isArray(plainUpdates.skills)) {
      const seen = new Set();
      plainUpdates.skills = plainUpdates.skills.filter((skill) => {
        const key = skill.toLowerCase();
        if (seen.has(key)) return false;
        seen.add(key);
        return true;
      });
    }

    const encryptedUpdates = encryptProfileFields(req.body, req.userDek);

    const profile = await Profile.findOneAndUpdate(
      { userId: req.user.id },
      { $set: { ...plainUpdates, ...encryptedUpdates } },
      { new: true, upsert: true, runValidators: true }
    ).lean();

    if (plainUpdates.name) {
      await User.findByIdAndUpdate(req.user.id, { $set: { name: plainUpdates.name } });
    }

    return sendSuccess(res, { profile: decryptProfileDoc(profile, req.userDek) });
  })
);

// --- Dealbreakers Settings ---

router.get(
  '/dealbreakers',
  asyncHandler(async (req, res) => {
    let config = await DealbreakerConfig.findOne({ userId: req.user.id }).lean();
    if (!config) {
      const created = await DealbreakerConfig.create({ userId: req.user.id });
      config = created.toObject();
    }
    return sendSuccess(res, { dealbreakers: config });
  })
);

router.put(
  '/dealbreakers',
  validate({ body: dealbreakersSchema }),
  asyncHandler(async (req, res) => {
    const updates = {};
    for (const k of [
      'minSalaryAnnual',
      'salaryCurrency',
      'allowedLocations',
      'excludedCompanies',
      'excludedKeywords',
      'maxExperienceGapYears',
    ]) {
      if (req.body[k] !== undefined) updates[k] = req.body[k];
    }
    if (req.body.weights) {
      for (const [wk, wv] of Object.entries(req.body.weights)) {
        if (wv !== undefined) updates[`weights.${wk}`] = wv;
      }
    }

    const config = await DealbreakerConfig.findOneAndUpdate(
      { userId: req.user.id },
      { $set: updates },
      { new: true, upsert: true, runValidators: true }
    ).lean();

    return sendSuccess(res, { dealbreakers: config });
  })
);

// --- Saved Q&A endpoints ---

router.get(
  '/answers',
  asyncHandler(async (req, res) => {
    const [answerDocs, historyDocs] = await Promise.all([
      SavedAnswer.find({ userId: req.user.id }).sort({ updatedAt: -1 }).lean(),
      AnswerHistory.find({ userId: req.user.id }).sort({ answeredAt: -1 }).lean(),
    ]);
    const answers = answerDocs.map((d) => decryptSavedAnswerDoc(d, req.userDek));
    const history = historyDocs.map((d) => decryptAnswerHistoryDoc(d, req.userDek));
    const conflicts = detectAnswerConflicts({ savedAnswers: answers, history });
    return sendSuccess(res, { answers, conflicts });
  })
);

router.post(
  '/answers',
  validate({ body: savedAnswerBodySchema }),
  asyncHandler(async (req, res) => {
    const encrypted = encryptSavedAnswerFields(req.body, req.userDek);
    const created = await SavedAnswer.create({
      userId: req.user.id,
      category: req.body.category,
      ...encrypted,
    });
    return sendSuccess(res, { answer: decryptSavedAnswerDoc(created.toObject(), req.userDek) }, 201);
  })
);

router.put(
  '/answers/:id',
  validate({ params: idParamSchema, body: savedAnswerBodySchema }),
  asyncHandler(async (req, res) => {
    const encrypted = encryptSavedAnswerFields(req.body, req.userDek);
    const updated = await SavedAnswer.findOneAndUpdate(
      { _id: req.params.id, userId: req.user.id },
      { $set: { category: req.body.category, ...encrypted } },
      { new: true, runValidators: true }
    ).lean();

    if (!updated) {
      throw ApiError.notFound('Saved answer not found.');
    }
    return sendSuccess(res, { answer: decryptSavedAnswerDoc(updated, req.userDek) });
  })
);

router.delete(
  '/answers/:id',
  validate({ params: idParamSchema }),
  asyncHandler(async (req, res) => {
    const deleted = await SavedAnswer.findOneAndDelete({
      _id: req.params.id,
      userId: req.user.id,
    }).lean();

    if (!deleted) {
      throw ApiError.notFound('Saved answer not found.');
    }
    return sendSuccess(res, { deletedId: req.params.id });
  })
);

// --- Answer History & Conflict Detection ---

router.get(
  '/answer-history',
  asyncHandler(async (req, res) => {
    const [historyDocs, answerDocs] = await Promise.all([
      AnswerHistory.find({ userId: req.user.id }).sort({ answeredAt: -1 }).lean(),
      SavedAnswer.find({ userId: req.user.id }).lean(),
    ]);

    const allHistory = historyDocs.map((d) => decryptAnswerHistoryDoc(d, req.userDek));
    const savedAnswers = answerDocs.map((d) => decryptSavedAnswerDoc(d, req.userDek));
    const conflicts = detectAnswerConflicts({ savedAnswers, history: allHistory });

    const q = String(req.query.q || '').trim().toLowerCase();
    const history = q
      ? allHistory.filter((item) =>
          [item.question, item.answer, item.company, item.conceptKey]
            .filter(Boolean)
            .some((v) => v.toLowerCase().includes(q))
        )
      : allHistory;

    return sendSuccess(res, { history, conflicts });
  })
);

router.post(
  '/answer-history',
  validate({ body: answerHistoryBodySchema }),
  asyncHandler(async (req, res) => {
    const conceptKey = inferConceptKey(req.body.question);
    const encrypted = encryptAnswerHistoryFields(
      { question: req.body.question, answer: req.body.answer },
      req.userDek
    );
    const created = await AnswerHistory.create({
      userId: req.user.id,
      conceptKey,
      company: req.body.company || '',
      jobId: req.body.jobId || null,
      source: req.body.source,
      answeredAt: req.body.answeredAt || new Date(),
      ...encrypted,
    });

    const [historyDocs, answerDocs] = await Promise.all([
      AnswerHistory.find({ userId: req.user.id }).sort({ answeredAt: -1 }).lean(),
      SavedAnswer.find({ userId: req.user.id }).lean(),
    ]);
    const conflicts = detectAnswerConflicts({
      savedAnswers: answerDocs.map((d) => decryptSavedAnswerDoc(d, req.userDek)),
      history: historyDocs.map((d) => decryptAnswerHistoryDoc(d, req.userDek)),
    });

    return sendSuccess(
      res,
      {
        entry: decryptAnswerHistoryDoc(created.toObject(), req.userDek),
        conflicts,
      },
      201
    );
  })
);

router.delete(
  '/answer-history/:id',
  validate({ params: idParamSchema }),
  asyncHandler(async (req, res) => {
    const deleted = await AnswerHistory.findOneAndDelete({
      _id: req.params.id,
      userId: req.user.id,
    }).lean();

    if (!deleted) throw ApiError.notFound('Answer history entry not found.');
    return sendSuccess(res, { deletedId: req.params.id });
  })
);

export default router;
