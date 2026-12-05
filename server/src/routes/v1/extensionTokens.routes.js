import express from 'express';
import mongoose from 'mongoose';
import { z } from 'zod';
import { ExtensionToken } from '../../models/ExtensionToken.js';
import { requireAuth } from '../../middleware/auth.js';
import { validate } from '../../middleware/validate.js';
import { ApiError } from '../../utils/apiError.js';
import { asyncHandler, sendSuccess } from '../../utils/apiResponse.js';
import { generateOpaqueToken, hashOpaqueToken } from '../../utils/encryption.js';
import { recordAuditLog } from '../../services/auditService.js';

const router = express.Router();
router.use(requireAuth);

export const EXTENSION_SCOPES = ['read:profile', 'write:jobs', 'read:answers', 'ai:answer'];

const createTokenSchema = z.object({
  name: z.string().trim().min(1, 'Token name is required').max(80),
  scopes: z
    .array(z.enum(EXTENSION_SCOPES))
    .min(1, 'Select at least one permission scope')
    .default(['read:profile', 'write:jobs', 'read:answers']),
  ttlDays: z.coerce.number().int().min(1).max(90).default(30),
});

const idParamSchema = z.object({
  id: z.string().refine((v) => mongoose.isValidObjectId(v), { message: 'Invalid token ID' }),
});

router.get(
  '/',
  asyncHandler(async (req, res) => {
    const tokens = await ExtensionToken.find({ userId: req.user.id })
      .select('_id name tokenPrefix scopes expiresAt lastUsedAt revokedAt createdAt')
      .sort({ createdAt: -1 })
      .limit(30)
      .lean();

    return sendSuccess(res, { tokens });
  })
);

router.post(
  '/',
  validate({ body: createTokenSchema }),
  asyncHandler(async (req, res) => {
    const activeCount = await ExtensionToken.countDocuments({
      userId: req.user.id,
      revokedAt: null,
      expiresAt: { $gt: new Date() },
    });

    if (activeCount >= 10) {
      throw ApiError.badRequest(
        'Maximum of 10 active extension tokens allowed. Revoke an older token first.'
      );
    }

    const { raw } = generateOpaqueToken(24);
    const plainToken = `jp_ext_${raw}`;
    const tokenHash = hashOpaqueToken(plainToken);
    const tokenPrefix = `${plainToken.slice(0, 14)}...`;
    const expiresAt = new Date(Date.now() + req.body.ttlDays * 24 * 60 * 60 * 1000);
    const uniqueScopes = Array.from(new Set(req.body.scopes));

    const created = await ExtensionToken.create({
      userId: req.user.id,
      name: req.body.name,
      tokenHash,
      tokenPrefix,
      scopes: uniqueScopes,
      expiresAt,
    });

    await recordAuditLog({
      userId: req.user.id,
      action: 'EXTENSION_TOKEN_CREATED',
      req,
      metadata: {
        tokenId: String(created._id),
        name: created.name,
        scopes: uniqueScopes,
      },
    });

    return sendSuccess(
      res,
      {
        token: plainToken,
        record: {
          _id: created._id,
          name: created.name,
          tokenPrefix: created.tokenPrefix,
          scopes: created.scopes,
          expiresAt: created.expiresAt,
          lastUsedAt: created.lastUsedAt,
          revokedAt: created.revokedAt,
          createdAt: created.createdAt,
        },
      },
      201
    );
  })
);

router.delete(
  '/:id',
  validate({ params: idParamSchema }),
  asyncHandler(async (req, res) => {
    const updated = await ExtensionToken.findOneAndUpdate(
      { _id: req.params.id, userId: req.user.id, revokedAt: null },
      { $set: { revokedAt: new Date() } },
      { new: true }
    )
      .select('_id name tokenPrefix scopes expiresAt lastUsedAt revokedAt createdAt')
      .lean();

    if (!updated) {
      throw ApiError.notFound('Active extension token not found.');
    }

    await recordAuditLog({
      userId: req.user.id,
      action: 'EXTENSION_TOKEN_REVOKED',
      req,
      metadata: { tokenId: req.params.id },
    });

    return sendSuccess(res, { revokedId: req.params.id, record: updated });
  })
);

export default router;
