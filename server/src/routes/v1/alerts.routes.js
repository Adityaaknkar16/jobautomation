import express from 'express';
import { z } from 'zod';
import { AlertSettings } from '../../models/AlertSettings.js';
import { requireAuth } from '../../middleware/auth.js';
import { validate } from '../../middleware/validate.js';
import { asyncHandler, sendSuccess } from '../../utils/apiResponse.js';
import {
  buildDailyDigestForUser,
  formatDigestText,
  getOrCreateAlertSettings,
  sendDailyDigestForUser,
} from '../../services/digestService.js';

const router = express.Router();
router.use(requireAuth);

const alertSettingsSchema = z.object({
  digestEnabled: z.boolean().optional(),
  preferredTimeUtc: z
    .string()
    .regex(/^(?:[01]\d|2[0-3]):[0-5]\d$/, 'Time must be HH:MM (UTC)')
    .optional(),
  channels: z
    .object({
      email: z.boolean().optional(),
      webPush: z.boolean().optional(),
      telegram: z.boolean().optional(),
    })
    .optional(),
  minScore: z.coerce.number().int().min(0).max(100).optional(),
});

router.get(
  '/settings',
  asyncHandler(async (req, res) => {
    const settings = await getOrCreateAlertSettings(req.user.id);
    return sendSuccess(res, { settings });
  })
);

router.put(
  '/settings',
  validate({ body: alertSettingsSchema }),
  asyncHandler(async (req, res) => {
    const updates = {};
    if (req.body.digestEnabled !== undefined) updates.digestEnabled = req.body.digestEnabled;
    if (req.body.preferredTimeUtc !== undefined) {
      updates.preferredTimeUtc = req.body.preferredTimeUtc;
    }
    if (req.body.minScore !== undefined) updates.minScore = req.body.minScore;
    if (req.body.channels) {
      for (const [k, v] of Object.entries(req.body.channels)) {
        if (v !== undefined) updates[`channels.${k}`] = v;
      }
    }

    const updateOp =
      Object.keys(updates).length > 0
        ? { $set: updates }
        : { $setOnInsert: { userId: req.user.id } };

    const settings = await AlertSettings.findOneAndUpdate(
      { userId: req.user.id },
      updateOp,
      { new: true, upsert: true, runValidators: true }
    ).lean();

    return sendSuccess(res, { settings });
  })
);

router.get(
  '/digest/preview',
  asyncHandler(async (req, res) => {
    const digest = await buildDailyDigestForUser({
      userId: req.user.id,
      userDek: req.userDek,
    });
    return sendSuccess(res, {
      ...digest,
      text: formatDigestText(digest),
    });
  })
);

router.post(
  '/digest/send',
  asyncHandler(async (req, res) => {
    const result = await sendDailyDigestForUser({
      userId: req.user.id,
      userDek: req.userDek,
    });
    return sendSuccess(res, result);
  })
);

export default router;
