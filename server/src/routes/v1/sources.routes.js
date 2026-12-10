import express from 'express';
import mongoose from 'mongoose';
import { z } from 'zod';
import { Company } from '../../models/Company.js';
import { Source, SOURCE_PLATFORMS } from '../../models/Source.js';
import { BUNDLED_300_COMPANIES } from '../../services/discovery/starterCompanies.js';
import {
  auditAndRegisterIndiaSource,
  buildManualSearchLinkForHost,
} from '../../services/discovery/complianceGate.js';
import { isForbiddenJobHost } from '../../utils/ssrf.js';
import { DiscoveredJob } from '../../models/DiscoveredJob.js';
import { requireAuth } from '../../middleware/auth.js';
import { validate } from '../../middleware/validate.js';
import { ApiError } from '../../utils/apiError.js';
import { asyncHandler, sendSuccess } from '../../utils/apiResponse.js';
import {
  buildJobBoardSearchLinks,
  syncMissingStarterSources,
} from '../../services/jobDiscovery.js';
import {
  normalizeCompanySlug,
  testDiscoverySource,
} from '../../services/discovery/adapters.js';
import {
  discoverCompanyBoardsViaSearch,
  resolveSourceInput,
} from '../../services/discovery/companyDiscovery.js';
import { getOrGenerateRoleProfile } from '../../services/discovery/roleProfileService.js';

const router = express.Router();
router.use(requireAuth);

const sourceBodySchema = z.object({
  name: z.string().trim().max(120).optional().default(''),
  platform: z.union([z.literal('auto'), z.enum(SOURCE_PLATFORMS)]).default('auto'),
  companyIdentifier: z.string().trim().max(400).optional().default(''),
  keywords: z.array(z.string().trim().min(1).max(80)).max(30).optional().default([]),
  locations: z.array(z.string().trim().min(1).max(80)).max(20).optional().default([]),
  schedule: z.enum(['manual', 'hourly', 'every_6h', 'daily']).optional().default('daily'),
  enabled: z.boolean().optional().default(true),
  captureRawPayloads: z.boolean().optional().default(false),
});

const sourcePatchSchema = z.object({
  name: z.string().trim().min(1, 'Source name is required').max(120).optional(),
  platform: z.enum(SOURCE_PLATFORMS).optional(),
  companyIdentifier: z.string().trim().max(120).optional(),
  keywords: z.array(z.string().trim().min(1).max(80)).max(30).optional(),
  locations: z.array(z.string().trim().min(1).max(80)).max(20).optional(),
  schedule: z.enum(['manual', 'hourly', 'every_6h', 'daily']).optional(),
  enabled: z.boolean().optional(),
  captureRawPayloads: z.boolean().optional(),
});

const idParamSchema = z.object({
  id: z.string().refine((v) => mongoose.isValidObjectId(v), { message: 'Invalid source ID' }),
});

router.get(
  '/search-links',
  asyncHandler(async (req, res) => {
    const role = String(req.query.role || '').trim();
    const city = String(req.query.city || '').trim();
    const fresher = req.query.fresher === 'true' || req.query.fresher === '1';
    return sendSuccess(res, {
      links: buildJobBoardSearchLinks({ role, city, fresher }),
    });
  })
);

router.get(
  '/',
  asyncHandler(async (req, res) => {
    const [sources, trackedCompaniesCount] = await Promise.all([
      Source.find({ userId: req.user.id }).sort({ updatedAt: -1 }).lean(),
      Company.countDocuments({ isActive: true }).catch(() => BUNDLED_300_COMPANIES.length),
    ]);
    return sendSuccess(res, {
      sources,
      trackedCompaniesCount: Math.max(trackedCompaniesCount || 0, BUNDLED_300_COMPANIES.length),
    });
  })
);

router.post(
  '/presets',
  asyncHandler(async (req, res) => {
    const added = await syncMissingStarterSources(req.user.id);
    const sources = await Source.find({ userId: req.user.id }).sort({ updatedAt: -1 }).lean();
    return sendSuccess(res, { added, sources }, 201);
  })
);

router.post(
  '/discover-companies',
  asyncHandler(async (req, res) => {
    const roleProfile = await getOrGenerateRoleProfile({
      userId: req.user.id,
      userDek: req.userDek,
      useAiSynonyms: false,
    });
    const titles =
      Array.isArray(req.body?.titles) && req.body.titles.length > 0
        ? req.body.titles
        : (roleProfile.targetTitles || []).map((t) => t.title);
    const locations =
      Array.isArray(req.body?.locations) && req.body.locations.length > 0
        ? req.body.locations
        : roleProfile.locations || ['India'];

    const discovery = await discoverCompanyBoardsViaSearch({
      userId: req.user.id,
      targetTitles: titles.length > 0 ? titles : ['Software Engineer'],
      locations,
    });
    const sources = await Source.find({ userId: req.user.id }).sort({ updatedAt: -1 }).lean();
    return sendSuccess(res, { ...discovery, sources });
  })
);

router.post(
  '/:id/test',
  validate({ params: idParamSchema }),
  asyncHandler(async (req, res) => {
    const source = await Source.findOne({ _id: req.params.id, userId: req.user.id }).lean();
    if (!source) throw ApiError.notFound('Source not found.');
    const result = await testDiscoverySource(source, {
      userId: req.user.id,
      userDek: req.userDek,
    });
    return sendSuccess(res, result);
  })
);

router.post(
  '/',
  validate({ body: sourceBodySchema }),
  asyncHandler(async (req, res) => {
    const resolved = await resolveSourceInput({
      name: req.body.name,
      platform: req.body.platform === 'auto' ? '' : req.body.platform,
      companyIdentifier: req.body.companyIdentifier || '',
    });
    const cleanedSlug = resolved.companyIdentifier;
    const needsSlug = [
      'greenhouse',
      'lever',
      'ashby',
      'workable',
      'smartrecruiters',
      'recruitee',
      'teamtailor',
      'personio',
      'government',
    ].includes(resolved.platform);
    if (needsSlug && !cleanedSlug) {
      throw ApiError.badRequest(
        `Company board identifier, slug, or career URL is required for ${resolved.platform}.`
      );
    }
    if (isForbiddenJobHost(cleanedSlug)) {
      throw ApiError.forbidden(
        'Automated crawling of this host is prohibited by compliance policy. Use Safe Search Links instead.',
        'FORBIDDEN_SOURCE_DOMAIN',
        { searchLink: buildManualSearchLinkForHost(cleanedSlug) }
      );
    }

    const source = await Source.create({
      userId: req.user.id,
      ...req.body,
      name: resolved.name,
      platform: resolved.platform,
      companyIdentifier: cleanedSlug,
      origin: 'manual',
    });
    await auditAndRegisterIndiaSource({
      name: resolved.name,
      url: /^https?:\/\//i.test(cleanedSlug) ? cleanedSlug : '',
      platform: resolved.platform,
      companyIdentifier: cleanedSlug,
      sourceType: resolved.platform === 'government' ? 'government' : 'indian_employer',
      addedBy: 'user',
    }).catch(() => {});
    return sendSuccess(res, { source }, 201);
  })
);

router.patch(
  '/:id',
  validate({ params: idParamSchema, body: sourcePatchSchema }),
  asyncHandler(async (req, res) => {
    const existing = await Source.findOne({ _id: req.params.id, userId: req.user.id }).lean();
    if (!existing) throw ApiError.notFound('Source not found.');
    const updates = { ...req.body };
    if (updates.companyIdentifier !== undefined) {
      if (isForbiddenJobHost(updates.companyIdentifier)) {
        throw ApiError.forbidden(
          'Automated crawling of this host is blocked by compliance policy.',
          'FORBIDDEN_SOURCE_DOMAIN',
          { searchLink: buildManualSearchLinkForHost(updates.companyIdentifier) }
        );
      }
      updates.companyIdentifier = normalizeCompanySlug(updates.companyIdentifier || '', updates.platform);
    }
    if (updates.enabled === true) {
      updates.consecutiveFailures = 0;
      updates.disabledReason = '';
      if (!updates.lastRunStatus) updates.lastRunStatus = 'idle';
    }

    const updated =
      Object.keys(updates).length > 0
        ? await Source.findOneAndUpdate(
            { _id: req.params.id, userId: req.user.id },
            { $set: updates },
            { new: true, runValidators: true }
          ).lean()
        : await Source.findOne({ _id: req.params.id, userId: req.user.id }).lean();

    if (!updated) throw ApiError.notFound('Source not found.');
    return sendSuccess(res, { source: updated });
  })
);

router.delete(
  '/:id',
  validate({ params: idParamSchema }),
  asyncHandler(async (req, res) => {
    const deleted = await Source.findOneAndDelete({
      _id: req.params.id,
      userId: req.user.id,
    }).lean();
    if (!deleted) throw ApiError.notFound('Source not found.');

    await DiscoveredJob.deleteMany({ userId: req.user.id, sourceId: deleted._id, status: 'new' });
    return sendSuccess(res, { deletedId: req.params.id });
  })
);

export default router;
