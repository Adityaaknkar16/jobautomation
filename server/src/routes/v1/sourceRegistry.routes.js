import express from 'express';
import mongoose from 'mongoose';
import { z } from 'zod';
import {
  SOURCE_REGISTRY_METHODS,
  SOURCE_REGISTRY_TYPES,
  SourceRegistry,
} from '../../models/SourceRegistry.js';
import { requireAuth } from '../../middleware/auth.js';
import { validate } from '../../middleware/validate.js';
import { ApiError } from '../../utils/apiError.js';
import { asyncHandler, sendSuccess } from '../../utils/apiResponse.js';
import {
  auditAndRegisterIndiaSource,
  buildManualSearchLinkForHost,
  seedIndiaSourceRegistry,
} from '../../services/discovery/complianceGate.js';
import { getOrGenerateRoleProfile } from '../../services/discovery/roleProfileService.js';

const router = express.Router();
router.use(requireAuth);

const auditBodySchema = z.object({
  name: z.string().trim().max(160).optional().default(''),
  url: z.string().trim().min(3).max(1000),
  platform: z.string().trim().max(60).optional().default('career_page'),
  companyIdentifier: z.string().trim().max(400).optional().default(''),
  sourceType: z.enum(SOURCE_REGISTRY_TYPES).optional().default('indian_employer'),
  method: z.enum(SOURCE_REGISTRY_METHODS).optional().default('jsonld'),
  termsNote: z.string().trim().max(600).optional().default(''),
  attributionRequired: z.boolean().optional().default(false),
  attributionText: z.string().trim().max(240).optional().default(''),
  rateLimit: z.coerce.number().int().min(500).max(60000).optional().default(2000),
});

const patchSchema = z.object({
  enabled: z.boolean().optional(),
  termsNote: z.string().trim().max(600).optional(),
  rateLimit: z.coerce.number().int().min(500).max(60000).optional(),
});

const idParamSchema = z.object({
  id: z.string().refine((v) => mongoose.isValidObjectId(v), { message: 'Invalid registry ID' }),
});

router.get(
  '/',
  asyncHandler(async (req, res) => {
    const count = await SourceRegistry.countDocuments().catch(() => 0);
    if (count === 0) {
      await seedIndiaSourceRegistry().catch(() => {});
    }

    const q = String(req.query.q || '').trim().toLowerCase();
    const statusFilter = String(req.query.status || 'all').trim();
    const entries = await SourceRegistry.find(
      statusFilter !== 'all' ? { status: statusFilter } : {}
    )
      .sort({ sourceType: 1, name: 1 })
      .lean();

    const filtered = q
      ? entries.filter((e) =>
          `${e.name} ${e.host} ${e.platform} ${e.sourceType}`.toLowerCase().includes(q)
        )
      : entries;

    const grouped = {
      ats_board: [],
      aggregator: [],
      indian_employer: [],
      government: [],
      fresher_internship: [],
      manual_only: [],
    };
    const statusCounts = {
      active: 0,
      needs_key: 0,
      manual_links_only: 0,
      disabled_after_errors: 0,
    };

    for (const item of filtered) {
      if (statusCounts[item.status] !== undefined) statusCounts[item.status] += 1;
      const bucket = grouped[item.sourceType] ? item.sourceType : 'indian_employer';
      grouped[bucket].push(item);
    }

    return sendSuccess(res, {
      entries: filtered,
      grouped,
      statusCounts,
      totalCount: filtered.length,
    });
  })
);

router.post(
  '/seed',
  asyncHandler(async (_req, res) => {
    const result = await seedIndiaSourceRegistry();
    return sendSuccess(res, result, 201);
  })
);

/**
 * Audit a new India site workflow: check denylist -> check robots.txt -> verify terms / API / feed / JSON-LD.
 * Rejects hard-denied sites (returns 403 explanation + manual search link) so UI/API cannot bypass policy.
 */
router.post(
  '/audit',
  validate({ body: auditBodySchema }),
  asyncHandler(async (req, res) => {
    const roleProfile = await getOrGenerateRoleProfile({
      userId: req.user.id,
      userDek: req.userDek,
      useAiSynonyms: false,
    }).catch(() => ({}));
    const role = roleProfile?.targetTitles?.[0]?.title || 'Software Engineer';
    const city = roleProfile?.preferredCities?.[0] || 'Bengaluru';

    const audit = await auditAndRegisterIndiaSource({
      ...req.body,
      addedBy: 'user',
      role,
      city,
    });

    if (audit.hardDenied) {
      throw ApiError.forbidden(audit.reason, 'FORBIDDEN_SOURCE_DOMAIN', {
        host: audit.host,
        manualLinksOnly: true,
        searchLink: audit.searchLink,
      });
    }

    return sendSuccess(res, audit, audit.allowed ? 201 : 200);
  })
);

router.patch(
  '/:id',
  validate({ params: idParamSchema, body: patchSchema }),
  asyncHandler(async (req, res) => {
    const existing = await SourceRegistry.findById(req.params.id).lean();
    if (!existing) throw ApiError.notFound('Source registry entry not found.');

    if (req.body.enabled === true && (existing.manualLinksOnly || existing.robotsAllowed === false)) {
      throw ApiError.forbidden(
        existing.manualLinksReason || 'Cannot enable a site blocked by compliance or robots.txt policy.',
        'FORBIDDEN_SOURCE_DOMAIN',
        { searchLink: buildManualSearchLinkForHost(existing.host) }
      );
    }

    const updates = { ...req.body };
    if (updates.enabled === true) {
      updates.status = 'active';
      updates.consecutiveFailures = 0;
      updates.consecutiveAuthRateErrors = 0;
      updates.disabledReason = '';
    }

    const updated = await SourceRegistry.findByIdAndUpdate(
      req.params.id,
      { $set: updates },
      { new: true }
    ).lean();
    return sendSuccess(res, { entry: updated });
  })
);

export default router;
