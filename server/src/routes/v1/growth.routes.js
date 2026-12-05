import express from 'express';
import mongoose from 'mongoose';
import { z } from 'zod';
import { CompanyResearch } from '../../models/CompanyResearch.js';
import { Job } from '../../models/Job.js';
import { Profile } from '../../models/Profile.js';
import { Resume } from '../../models/Resume.js';
import { requireAuth } from '../../middleware/auth.js';
import { validate } from '../../middleware/validate.js';
import { aiLimiter } from '../../middleware/rateLimit.js';
import { ApiError } from '../../utils/apiError.js';
import { asyncHandler, sendSuccess } from '../../utils/apiResponse.js';
import {
  decryptCompanyResearchDoc,
  decryptJobDoc,
  decryptProfileDoc,
  decryptResumeDoc,
  encryptCompanyResearchFields,
} from '../../services/fieldCrypto.js';
import {
  buildBaselineCompanyCard,
  generateCompanyResearchCardWithAI,
  optimizeLinkedInSectionWithAI,
} from '../../services/researchAndLinkedinService.js';

const router = express.Router();
router.use(requireAuth);

const optionalObjectId = z
  .union([
    z.null(),
    z.literal(''),
    z.string().refine((v) => mongoose.isValidObjectId(v), { message: 'Invalid ObjectId' }),
  ])
  .optional();

const researchBodySchema = z.object({
  jobId: optionalObjectId,
  company: z.string().trim().max(160).optional().default(''),
  role: z.string().trim().max(200).optional().default(''),
  jdText: z.string().max(100000).optional().default(''),
  notes: z.string().max(10000).optional().default(''),
  useAi: z.boolean().optional().default(true),
  provider: z.union([z.literal(''), z.enum(['openrouter', 'gemini'])]).optional().default(''),
  model: z.string().trim().max(120).optional().default(''),
});

const linkedinBodySchema = z.object({
  targetRole: z.string().trim().min(1, 'Target role is required').max(160),
  section: z.enum(['headline', 'about', 'experience_bullets', 'skills']).default('headline'),
  currentText: z.string().max(15000).optional().default(''),
  useAi: z.boolean().optional().default(true),
  provider: z.union([z.literal(''), z.enum(['openrouter', 'gemini'])]).optional().default(''),
  model: z.string().trim().max(120).optional().default(''),
});

const idParamSchema = z.object({
  id: z.string().refine((v) => mongoose.isValidObjectId(v), { message: 'Invalid ID' }),
});

router.get(
  '/company-cards',
  asyncHandler(async (req, res) => {
    const docs = await CompanyResearch.find({ userId: req.user.id })
      .sort({ createdAt: -1 })
      .limit(50)
      .lean();
    return sendSuccess(res, {
      cards: docs.map((d) => decryptCompanyResearchDoc(d, req.userDek)),
    });
  })
);

router.post(
  '/company-cards',
  aiLimiter,
  validate({ body: researchBodySchema }),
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

    if (!company) {
      throw ApiError.badRequest('Company name is required (or pick a tracked job).');
    }

    let card;
    let provider = 'local';
    let model = 'deterministic';

    if (req.body.useAi) {
      const profileDoc = await Profile.findOne({ userId: req.user.id }).lean();
      const profile = decryptProfileDoc(profileDoc, req.userDek) || {};
      const out = await generateCompanyResearchCardWithAI({
        userId: req.user.id,
        userDek: req.userDek,
        privacyMode: req.user.privacyMode,
        profile,
        company,
        role,
        jdText,
        notes: req.body.notes,
        provider: req.body.provider,
        model: req.body.model,
      });
      card = out.card;
      provider = out.provider;
      model = out.model;
    } else {
      card = buildBaselineCompanyCard({ company, role, jdText, notes: req.body.notes });
    }

    const encrypted = encryptCompanyResearchFields(card, req.userDek);
    const created = await CompanyResearch.create({
      userId: req.user.id,
      jobId: req.body.jobId || null,
      company,
      role,
      provider,
      model,
      ...encrypted,
    });

    return sendSuccess(
      res,
      { companyCard: decryptCompanyResearchDoc(created.toObject(), req.userDek) },
      201
    );
  })
);

router.delete(
  '/company-cards/:id',
  validate({ params: idParamSchema }),
  asyncHandler(async (req, res) => {
    const deleted = await CompanyResearch.findOneAndDelete({
      _id: req.params.id,
      userId: req.user.id,
    }).lean();
    if (!deleted) throw ApiError.notFound('Company research card not found.');
    return sendSuccess(res, { deletedId: req.params.id });
  })
);

router.post(
  '/linkedin/optimize',
  aiLimiter,
  validate({ body: linkedinBodySchema }),
  asyncHandler(async (req, res) => {
    const [profileDoc, masterDoc] = await Promise.all([
      Profile.findOne({ userId: req.user.id }).lean(),
      Resume.findOne({ userId: req.user.id, isMaster: true }).lean(),
    ]);
    const profile = decryptProfileDoc(profileDoc, req.userDek) || {};
    const master = decryptResumeDoc(masterDoc, req.userDek);

    const out = await optimizeLinkedInSectionWithAI({
      userId: req.user.id,
      userDek: req.userDek,
      privacyMode: req.user.privacyMode,
      profile,
      masterResumeText: master?.rawText || '',
      targetRole: req.body.targetRole,
      section: req.body.section,
      currentText: req.body.currentText,
      useAi: req.body.useAi,
      provider: req.body.provider,
      model: req.body.model,
    });

    return sendSuccess(res, out);
  })
);

export default router;
