import express from 'express';
import mongoose from 'mongoose';
import { z } from 'zod';
import { EmailDraft, DRAFT_KINDS } from '../../models/EmailDraft.js';
import { Job } from '../../models/Job.js';
import { requireAuth } from '../../middleware/auth.js';
import { validate } from '../../middleware/validate.js';
import { ApiError } from '../../utils/apiError.js';
import { asyncHandler, sendSuccess } from '../../utils/apiResponse.js';
import { decryptDraftDoc, encryptDraftFields } from '../../services/fieldCrypto.js';

const router = express.Router();
router.use(requireAuth);

const draftBodySchema = z.object({
  jobId: z
    .union([
      z.null(),
      z.literal(''),
      z.string().refine((v) => mongoose.isValidObjectId(v), { message: 'Invalid jobId' }),
    ])
    .optional(),
  kind: z.enum(DRAFT_KINDS).optional().default('cold_email'),
  style: z.string().trim().max(80).optional().default('concise'),
  language: z.enum(['en', 'hi', 'mr']).optional().default('en'),
  recipientName: z.string().trim().max(120).optional().default(''),
  recipientEmail: z.union([z.literal(''), z.string().trim().email()]).optional().default(''),
  subject: z.string().trim().max(300).optional().default(''),
  body: z.string().trim().min(1, 'Draft body is required').max(30000),
  status: z.enum(['draft', 'approved', 'opened_mailto', 'sent']).optional().default('draft'),
});

const draftPatchSchema = draftBodySchema.partial();

const idParamSchema = z.object({
  id: z.string().refine((v) => mongoose.isValidObjectId(v), { message: 'Invalid draft ID' }),
});

router.get(
  '/',
  asyncHandler(async (req, res) => {
    const filter = { userId: req.user.id };
    if (req.query.jobId && mongoose.isValidObjectId(req.query.jobId)) {
      filter.jobId = req.query.jobId;
    }

    const docs = await EmailDraft.find(filter)
      .populate('jobId', 'company title status')
      .sort({ updatedAt: -1 })
      .lean();

    const drafts = docs.map((d) => ({
      ...decryptDraftDoc(d, req.userDek),
      job: d.jobId && typeof d.jobId === 'object' ? d.jobId : null,
    }));

    return sendSuccess(res, { drafts });
  })
);

router.post(
  '/',
  validate({ body: draftBodySchema }),
  asyncHandler(async (req, res) => {
    if (req.body.jobId) {
      const ownedJob = await Job.exists({ _id: req.body.jobId, userId: req.user.id });
      if (!ownedJob) throw ApiError.notFound('Referenced job not found.');
    }
    const encrypted = encryptDraftFields(req.body, req.userDek);
    const created = await EmailDraft.create({
      userId: req.user.id,
      jobId: req.body.jobId || null,
      kind: req.body.kind,
      style: req.body.style,
      language: req.body.language,
      status: req.body.status,
      ...encrypted,
    });
    return sendSuccess(res, { draft: decryptDraftDoc(created.toObject(), req.userDek) }, 201);
  })
);

router.patch(
  '/:id',
  validate({ params: idParamSchema, body: draftPatchSchema }),
  asyncHandler(async (req, res) => {
    const draft = await EmailDraft.findOne({ _id: req.params.id, userId: req.user.id });
    if (!draft) throw ApiError.notFound('Draft not found.');

    if (req.body.jobId) {
      const ownedJob = await Job.exists({ _id: req.body.jobId, userId: req.user.id });
      if (!ownedJob) throw ApiError.notFound('Referenced job not found.');
    }

    const encrypted = encryptDraftFields(req.body, req.userDek);
    for (const k of ['kind', 'style', 'language', 'status']) {
      if (req.body[k] !== undefined) draft[k] = req.body[k];
    }
    if (req.body.jobId !== undefined) {
      draft.jobId = req.body.jobId || null;
    }
    Object.assign(draft, encrypted);
    await draft.save();

    return sendSuccess(res, { draft: decryptDraftDoc(draft.toObject(), req.userDek) });
  })
);

router.delete(
  '/:id',
  validate({ params: idParamSchema }),
  asyncHandler(async (req, res) => {
    const deleted = await EmailDraft.findOneAndDelete({
      _id: req.params.id,
      userId: req.user.id,
    }).lean();
    if (!deleted) throw ApiError.notFound('Draft not found.');
    return sendSuccess(res, { deletedId: req.params.id });
  })
);

export default router;
