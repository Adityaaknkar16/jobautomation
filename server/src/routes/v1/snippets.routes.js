import express from 'express';
import mongoose from 'mongoose';
import { z } from 'zod';
import { CoverLetterSnippet } from '../../models/CoverLetterSnippet.js';
import { requireAuth } from '../../middleware/auth.js';
import { validate } from '../../middleware/validate.js';
import { ApiError } from '../../utils/apiError.js';
import { asyncHandler, sendSuccess } from '../../utils/apiResponse.js';
import { decryptSnippetDoc, encryptSnippetFields } from '../../services/fieldCrypto.js';

const router = express.Router();
router.use(requireAuth);

const snippetBodySchema = z.object({
  title: z.string().trim().min(1, 'Title is required').max(140),
  tags: z.array(z.string().trim().min(1).max(40)).max(15).optional().default([]),
  content: z.string().trim().min(5, 'Snippet content is required').max(10000),
});

const idParamSchema = z.object({
  id: z.string().refine((v) => mongoose.isValidObjectId(v), { message: 'Invalid snippet ID' }),
});

router.get(
  '/',
  asyncHandler(async (req, res) => {
    const docs = await CoverLetterSnippet.find({ userId: req.user.id })
      .sort({ usageCount: -1, updatedAt: -1 })
      .lean();
    return sendSuccess(res, {
      snippets: docs.map((d) => decryptSnippetDoc(d, req.userDek)),
    });
  })
);

router.post(
  '/',
  validate({ body: snippetBodySchema }),
  asyncHandler(async (req, res) => {
    const encrypted = encryptSnippetFields({ content: req.body.content }, req.userDek);
    const created = await CoverLetterSnippet.create({
      userId: req.user.id,
      title: req.body.title,
      tags: req.body.tags,
      ...encrypted,
    });
    return sendSuccess(res, { snippet: decryptSnippetDoc(created.toObject(), req.userDek) }, 201);
  })
);

router.put(
  '/:id',
  validate({ params: idParamSchema, body: snippetBodySchema }),
  asyncHandler(async (req, res) => {
    const encrypted = encryptSnippetFields({ content: req.body.content }, req.userDek);
    const updated = await CoverLetterSnippet.findOneAndUpdate(
      { _id: req.params.id, userId: req.user.id },
      {
        $set: {
          title: req.body.title,
          tags: req.body.tags,
          ...encrypted,
        },
      },
      { new: true, runValidators: true }
    ).lean();

    if (!updated) throw ApiError.notFound('Cover letter snippet not found.');
    return sendSuccess(res, { snippet: decryptSnippetDoc(updated, req.userDek) });
  })
);

router.delete(
  '/:id',
  validate({ params: idParamSchema }),
  asyncHandler(async (req, res) => {
    const deleted = await CoverLetterSnippet.findOneAndDelete({
      _id: req.params.id,
      userId: req.user.id,
    }).lean();
    if (!deleted) throw ApiError.notFound('Cover letter snippet not found.');
    return sendSuccess(res, { deletedId: req.params.id });
  })
);

export default router;
