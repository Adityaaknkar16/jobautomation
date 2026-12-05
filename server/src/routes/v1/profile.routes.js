import express from 'express';
import mongoose from 'mongoose';
import { z } from 'zod';
import { Profile } from '../../models/Profile.js';
import { User } from '../../models/User.js';
import { SavedAnswer } from '../../models/SavedAnswer.js';
import { requireAuth } from '../../middleware/auth.js';
import { validate } from '../../middleware/validate.js';
import { ApiError } from '../../utils/apiError.js';
import { asyncHandler, sendSuccess } from '../../utils/apiResponse.js';
import { encryptField } from '../../utils/encryption.js';
import {
  decryptProfileDoc,
  decryptSavedAnswerDoc,
  encryptProfileFields,
  encryptSavedAnswerFields,
} from '../../services/fieldCrypto.js';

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

// --- Saved Q&A endpoints ---

router.get(
  '/answers',
  asyncHandler(async (req, res) => {
    const docs = await SavedAnswer.find({ userId: req.user.id })
      .sort({ updatedAt: -1 })
      .lean();
    const answers = docs.map((d) => decryptSavedAnswerDoc(d, req.userDek));
    return sendSuccess(res, { answers });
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

export default router;
