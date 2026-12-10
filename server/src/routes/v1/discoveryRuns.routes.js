import express from 'express';
import mongoose from 'mongoose';
import { z } from 'zod';
import { DiscoveryUserRun } from '../../models/DiscoveryUserRun.js';
import { requireAuth } from '../../middleware/auth.js';
import { validate } from '../../middleware/validate.js';
import { ApiError } from '../../utils/apiError.js';
import { asyncHandler, sendSuccess } from '../../utils/apiResponse.js';
import { startUserDiscoveryRun } from '../../services/jobDiscovery.js';

const router = express.Router();
router.use(requireAuth);

const createRunSchema = z.object({
  sourceIds: z
    .array(z.string().refine((v) => mongoose.isValidObjectId(v)))
    .max(50)
    .optional(),
  includeStarterPresets: z.boolean().optional().default(true),
  async: z.boolean().optional().default(true),
  maxSources: z.coerce.number().int().min(1).max(400).optional().default(60),
});

const runIdParamSchema = z.object({
  id: z.string().refine((v) => mongoose.isValidObjectId(v), {
    message: 'Invalid discovery run ID',
  }),
});

router.post(
  '/runs',
  validate({ body: createRunSchema }),
  asyncHandler(async (req, res) => {
    const result = await startUserDiscoveryRun({
      userId: req.user.id,
      sourceIds: req.body.sourceIds,
      includeStarterPresets: req.body.includeStarterPresets,
      trigger: 'manual',
      background: req.body.async !== false,
      maxSources: req.body.maxSources,
    });
    return sendSuccess(
      res,
      {
        run: result.run,
        ...(result.results ? { results: result.results } : {}),
      },
      result.background ? 202 : 200
    );
  })
);

router.get(
  '/runs',
  asyncHandler(async (req, res) => {
    const runs = await DiscoveryUserRun.find({ userId: req.user.id })
      .sort({ startedAt: -1 })
      .limit(15)
      .lean();
    return sendSuccess(res, { runs });
  })
);

router.get(
  '/runs/:id',
  validate({ params: runIdParamSchema }),
  asyncHandler(async (req, res) => {
    const run = await DiscoveryUserRun.findOne({
      _id: req.params.id,
      userId: req.user.id,
    }).lean();
    if (!run) {
      throw ApiError.notFound('Discovery run not found.');
    }
    return sendSuccess(res, { run });
  })
);

export default router;
