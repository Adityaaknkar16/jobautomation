import express from 'express';
import mongoose from 'mongoose';
import { z } from 'zod';
import { OFFER_REMOTE_POLICIES, OFFER_STATUSES, Offer } from '../../models/Offer.js';
import { Job } from '../../models/Job.js';
import { Profile } from '../../models/Profile.js';
import { requireAuth } from '../../middleware/auth.js';
import { validate } from '../../middleware/validate.js';
import { aiLimiter } from '../../middleware/rateLimit.js';
import { ApiError } from '../../utils/apiError.js';
import { asyncHandler, sendSuccess } from '../../utils/apiResponse.js';
import {
  decryptOfferDoc,
  decryptProfileDoc,
  encryptOfferFields,
} from '../../services/fieldCrypto.js';
import {
  compareOffersNormalized,
  draftOfferNegotiationWithAI,
  normalizeOfferCompensation,
} from '../../services/offerComparisonService.js';

const router = express.Router();
router.use(requireAuth);

const optionalObjectId = z
  .union([
    z.null(),
    z.literal(''),
    z.string().refine((v) => mongoose.isValidObjectId(v), { message: 'Invalid ObjectId' }),
  ])
  .optional();

const compensationSchema = z.object({
  baseSalary: z.coerce.number().min(0).default(0),
  signingBonus: z.coerce.number().min(0).default(0),
  annualBonusTarget: z.coerce.number().min(0).default(0),
  annualBonusPct: z.coerce.number().min(0).max(200).default(0),
  equityTotal: z.coerce.number().min(0).default(0),
  equityVestYears: z.coerce.number().min(1).max(10).default(4),
  equityCliffYears: z.coerce.number().min(0).max(4).default(1),
  relocationBonus: z.coerce.number().min(0).default(0),
  benefitsValueAnnual: z.coerce.number().min(0).default(0),
  taxRateEstimatePct: z.coerce.number().min(0).max(70).default(0),
  costOfLivingIndex: z.coerce.number().min(20).max(400).default(100),
  notes: z.string().max(5000).optional().default(''),
});

const compensationPatchSchema = z.object({
  baseSalary: z.coerce.number().min(0).optional(),
  signingBonus: z.coerce.number().min(0).optional(),
  annualBonusTarget: z.coerce.number().min(0).optional(),
  annualBonusPct: z.coerce.number().min(0).max(200).optional(),
  equityTotal: z.coerce.number().min(0).optional(),
  equityVestYears: z.coerce.number().min(1).max(10).optional(),
  equityCliffYears: z.coerce.number().min(0).max(4).optional(),
  relocationBonus: z.coerce.number().min(0).optional(),
  benefitsValueAnnual: z.coerce.number().min(0).optional(),
  taxRateEstimatePct: z.coerce.number().min(0).max(70).optional(),
  costOfLivingIndex: z.coerce.number().min(20).max(400).optional(),
  notes: z.string().max(5000).optional(),
});

const offerBodySchema = z.object({
  jobId: optionalObjectId,
  company: z.string().trim().min(1, 'Company is required').max(160),
  role: z.string().trim().min(1, 'Role is required').max(200),
  location: z.string().trim().max(160).optional().default(''),
  remotePolicy: z.enum(OFFER_REMOTE_POLICIES).optional().default('hybrid'),
  currency: z.string().trim().min(2).max(10).optional().default('INR'),
  status: z.enum(OFFER_STATUSES).optional().default('evaluating'),
  decisionDeadline: z.union([z.null(), z.literal(''), z.coerce.date()]).optional(),
  compensation: compensationSchema,
});

const offerPatchSchema = z.object({
  jobId: optionalObjectId,
  company: z.string().trim().min(1, 'Company is required').max(160).optional(),
  role: z.string().trim().min(1, 'Role is required').max(200).optional(),
  location: z.string().trim().max(160).optional(),
  remotePolicy: z.enum(OFFER_REMOTE_POLICIES).optional(),
  currency: z.string().trim().min(2).max(10).optional(),
  status: z.enum(OFFER_STATUSES).optional(),
  decisionDeadline: z.union([z.null(), z.literal(''), z.coerce.date()]).optional(),
  compensation: compensationPatchSchema.optional(),
});

const negotiationSchema = z.object({
  targetAsk: z.string().trim().max(500).optional().default(''),
  leverageNotes: z.string().trim().max(2000).optional().default(''),
  competingOfferIds: z
    .array(z.string().refine((v) => mongoose.isValidObjectId(v)))
    .max(10)
    .optional()
    .default([]),
  provider: z.union([z.literal(''), z.enum(['openrouter', 'gemini'])]).optional().default(''),
  model: z.string().trim().max(120).optional().default(''),
});

const idParamSchema = z.object({
  id: z.string().refine((v) => mongoose.isValidObjectId(v), { message: 'Invalid offer ID' }),
});

router.get(
  '/',
  asyncHandler(async (req, res) => {
    const docs = await Offer.find({ userId: req.user.id }).sort({ createdAt: -1 }).lean();
    const decrypted = docs.map((d) => decryptOfferDoc(d, req.userDek));
    return sendSuccess(res, compareOffersNormalized(decrypted));
  })
);

router.post(
  '/',
  validate({ body: offerBodySchema }),
  asyncHandler(async (req, res) => {
    if (req.body.jobId) {
      const exists = await Job.findOne({ _id: req.body.jobId, userId: req.user.id }).lean();
      if (!exists) throw ApiError.notFound('Linked job not found.');
    }

    const encrypted = encryptOfferFields(req.body.compensation, req.userDek);
    const created = await Offer.create({
      userId: req.user.id,
      jobId: req.body.jobId || null,
      company: req.body.company,
      role: req.body.role,
      location: req.body.location,
      remotePolicy: req.body.remotePolicy,
      currency: req.body.currency.toUpperCase(),
      status: req.body.status,
      decisionDeadline: req.body.decisionDeadline || null,
      ...encrypted,
    });

    const decoded = decryptOfferDoc(created.toObject(), req.userDek);
    return sendSuccess(
      res,
      { offer: { ...decoded, computed: normalizeOfferCompensation(decoded.compensation) } },
      201
    );
  })
);

router.patch(
  '/:id',
  validate({ params: idParamSchema, body: offerPatchSchema }),
  asyncHandler(async (req, res) => {
    const existing = await Offer.findOne({ _id: req.params.id, userId: req.user.id });
    if (!existing) throw ApiError.notFound('Offer not found.');

    if (req.body.jobId !== undefined) {
      if (req.body.jobId) {
        const ownedJob = await Job.exists({ _id: req.body.jobId, userId: req.user.id });
        if (!ownedJob) throw ApiError.notFound('Referenced job not found.');
        existing.jobId = req.body.jobId;
      } else {
        existing.jobId = null;
      }
    }

    const decoded = decryptOfferDoc(existing.toObject(), req.userDek);
    for (const k of ['company', 'role', 'location', 'remotePolicy', 'status', 'decisionDeadline']) {
      if (req.body[k] !== undefined) {
        existing[k] = k === 'decisionDeadline' && !req.body[k] ? null : req.body[k];
      }
    }
    if (req.body.currency !== undefined) {
      existing.currency = req.body.currency.toUpperCase();
    }
    if (req.body.compensation) {
      const mergedComp = { ...(decoded.compensation || {}), ...req.body.compensation };
      const enc = encryptOfferFields(mergedComp, req.userDek);
      existing.compensationEncrypted = enc.compensationEncrypted;
    }

    await existing.save();
    const updatedDecoded = decryptOfferDoc(existing.toObject(), req.userDek);
    return sendSuccess(res, {
      offer: {
        ...updatedDecoded,
        computed: normalizeOfferCompensation(updatedDecoded.compensation),
      },
    });
  })
);

router.post(
  '/:id/negotiation-script',
  aiLimiter,
  validate({ params: idParamSchema, body: negotiationSchema }),
  asyncHandler(async (req, res) => {
    const targetDoc = await Offer.findOne({ _id: req.params.id, userId: req.user.id }).lean();
    if (!targetDoc) throw ApiError.notFound('Offer not found.');

    const [competingDocs, profileDoc] = await Promise.all([
      req.body.competingOfferIds.length > 0
        ? Offer.find({
            _id: { $in: req.body.competingOfferIds },
            userId: req.user.id,
          }).lean()
        : [],
      Profile.findOne({ userId: req.user.id }).lean(),
    ]);

    const result = await draftOfferNegotiationWithAI({
      userId: req.user.id,
      userDek: req.userDek,
      privacyMode: req.user.privacyMode,
      profile: decryptProfileDoc(profileDoc, req.userDek) || {},
      targetOffer: decryptOfferDoc(targetDoc, req.userDek),
      competingOffers: competingDocs.map((d) => decryptOfferDoc(d, req.userDek)),
      targetAsk: req.body.targetAsk,
      leverageNotes: req.body.leverageNotes,
      provider: req.body.provider,
      model: req.body.model,
    });

    return sendSuccess(res, result);
  })
);

router.delete(
  '/:id',
  validate({ params: idParamSchema }),
  asyncHandler(async (req, res) => {
    const deleted = await Offer.findOneAndDelete({
      _id: req.params.id,
      userId: req.user.id,
    }).lean();
    if (!deleted) throw ApiError.notFound('Offer not found.');
    return sendSuccess(res, { deletedId: req.params.id });
  })
);

export default router;
