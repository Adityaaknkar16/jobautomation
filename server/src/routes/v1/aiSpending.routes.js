import express from 'express';
import { z } from 'zod';
import { AISpendingConfig } from '../../models/AISpendingConfig.js';
import { requireAuth } from '../../middleware/auth.js';
import { validate } from '../../middleware/validate.js';
import { asyncHandler, sendSuccess } from '../../utils/apiResponse.js';
import { getFullSpendingReport } from '../../services/spendingMeter.js';
import { recordAuditLog } from '../../services/auditService.js';

const router = express.Router();
router.use(requireAuth);

const perFeatureSchema = z
  .object({
    tailor: z.coerce.number().int().min(1).max(500).optional(),
    email: z.coerce.number().int().min(1).max(500).optional(),
    answer: z.coerce.number().int().min(1).max(500).optional(),
    prep: z.coerce.number().int().min(1).max(500).optional(),
    mock: z.coerce.number().int().min(1).max(500).optional(),
    debrief: z.coerce.number().int().min(1).max(500).optional(),
    linkedin: z.coerce.number().int().min(1).max(500).optional(),
    company_card: z.coerce.number().int().min(1).max(500).optional(),
  })
  .optional();

const updateConfigSchema = z.object({
  monthlyCapUsd: z.coerce.number().min(0).max(10000).optional(),
  warningThresholdPercent: z.coerce.number().min(1).max(100).optional(),
  perFeatureLimits: perFeatureSchema,
});

router.get(
  '/',
  asyncHandler(async (req, res) => {
    const report = await getFullSpendingReport(req.user.id);
    return sendSuccess(res, report);
  })
);

router.put(
  '/',
  validate({ body: updateConfigSchema }),
  asyncHandler(async (req, res) => {
    const updates = {};
    if (req.body.monthlyCapUsd !== undefined) {
      updates.monthlyCapUsd = req.body.monthlyCapUsd;
    }
    if (req.body.warningThresholdPercent !== undefined) {
      updates.warningThresholdPercent = req.body.warningThresholdPercent;
    }
    if (req.body.perFeatureLimits) {
      for (const [feature, limit] of Object.entries(req.body.perFeatureLimits)) {
        if (limit !== undefined) {
          updates[`perFeatureLimits.${feature}`] = limit;
        }
      }
    }

    const updateOp =
      Object.keys(updates).length > 0
        ? { $set: updates }
        : { $setOnInsert: { userId: req.user.id } };

    await AISpendingConfig.findOneAndUpdate(
      { userId: req.user.id },
      updateOp,
      { new: true, upsert: true, runValidators: true }
    );

    await recordAuditLog({
      userId: req.user.id,
      action: 'AI_SPENDING_CONFIG_UPDATED',
      req,
      metadata: {
        monthlyCapUsd: req.body.monthlyCapUsd,
        warningThresholdPercent: req.body.warningThresholdPercent,
      },
    });

    const report = await getFullSpendingReport(req.user.id);
    return sendSuccess(res, report);
  })
);

export default router;
