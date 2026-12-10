import express from 'express';
import { z } from 'zod';
import { requireAuth } from '../../middleware/auth.js';
import { validate } from '../../middleware/validate.js';
import { RoleProfile } from '../../models/RoleProfile.js';
import { Resume } from '../../models/Resume.js';
import { decryptResumeDoc } from '../../services/fieldCrypto.js';
import {
  expandDeterministicTitleSynonyms,
  getOrGenerateRoleProfile,
  getPreviewSampleJobs,
} from '../../services/discovery/roleProfileService.js';
import {
  evaluateHardFilters,
  scoreJobAgainstRoleProfile,
} from '../../services/discovery/matchingEngine.js';
import { asyncHandler, sendSuccess } from '../../utils/apiResponse.js';

const router = express.Router();
router.use(requireAuth);

const weightedTitleSchema = z.object({
  title: z.string().trim().min(1).max(140),
  weight: z.coerce.number().min(0.1).max(3).optional().default(1),
  source: z.enum(['user', 'ai', 'alias']).optional().default('user'),
});

const updateRoleProfileSchema = z.object({
  targetTitles: z.array(weightedTitleSchema).max(15).optional(),
  titleSynonyms: z.array(weightedTitleSchema).max(25).optional(),
  mustHaveSkills: z.array(z.string().trim().min(1).max(60)).max(50).optional(),
  niceToHaveSkills: z.array(z.string().trim().min(1).max(60)).max(50).optional(),
  avoidSkills: z.array(z.string().trim().min(1).max(60)).max(50).optional(),
  experienceMin: z.coerce.number().min(0).max(50).optional(),
  experienceMax: z.coerce.number().min(0).max(50).optional(),
  employmentTypes: z
    .array(z.enum(['full_time', 'internship', 'contract', 'part_time']))
    .max(4)
    .optional(),
  locations: z.array(z.string().trim().min(1).max(100)).max(30).optional(),
  preferredCountries: z.array(z.string().trim().min(2).max(10)).max(20).optional(),
  preferredCities: z.array(z.string().trim().min(1).max(80)).max(30).optional(),
  remotePreference: z.enum(['any', 'india_remote', 'worldwide_remote', 'onsite_hybrid']).optional(),
  acceptedTimezoneOverlapHours: z.coerce.number().min(0).max(12).optional(),
  showVisaRelocationJobs: z.boolean().optional(),
  remoteFromIndia: z.boolean().optional(),
  allowWorldwideRemote: z.boolean().optional(),
  minSalary: z.union([z.null(), z.coerce.number().min(0)]).optional(),
  minSalaryCurrency: z.string().trim().min(2).max(10).optional(),
  excludedCompanies: z.array(z.string().trim().min(1).max(120)).max(100).optional(),
  excludedKeywords: z.array(z.string().trim().min(1).max(100)).max(100).optional(),
  language: z.string().trim().min(2).max(10).optional(),
  reviewed: z.boolean().optional(),
});

router.get(
  '/',
  asyncHandler(async (req, res) => {
    const roleProfile = await getOrGenerateRoleProfile({
      userId: req.user.id,
      userDek: req.userDek,
      privacyMode: req.user.privacyMode,
      forceRegenerate: false,
      useAiSynonyms: false,
    });
    return sendSuccess(res, { roleProfile });
  })
);

router.post(
  '/generate',
  asyncHandler(async (req, res) => {
    const useAiSynonyms = req.body?.useAiSynonyms !== false;
    const roleProfile = await getOrGenerateRoleProfile({
      userId: req.user.id,
      userDek: req.userDek,
      privacyMode: req.user.privacyMode,
      forceRegenerate: true,
      useAiSynonyms,
    });
    return sendSuccess(res, { roleProfile });
  })
);

router.put(
  '/',
  validate({ body: updateRoleProfileSchema }),
  asyncHandler(async (req, res) => {
    await getOrGenerateRoleProfile({
      userId: req.user.id,
      userDek: req.userDek,
      useAiSynonyms: false,
    });

    const updates = {};
    for (const field of [
      'targetTitles',
      'titleSynonyms',
      'mustHaveSkills',
      'niceToHaveSkills',
      'avoidSkills',
      'experienceMin',
      'experienceMax',
      'employmentTypes',
      'locations',
      'preferredCountries',
      'preferredCities',
      'remotePreference',
      'acceptedTimezoneOverlapHours',
      'showVisaRelocationJobs',
      'remoteFromIndia',
      'allowWorldwideRemote',
      'minSalary',
      'minSalaryCurrency',
      'excludedCompanies',
      'excludedKeywords',
      'language',
      'reviewed',
    ]) {
      if (req.body[field] !== undefined) updates[field] = req.body[field];
    }

    if (req.body.targetTitles && req.body.titleSynonyms === undefined) {
      updates.titleSynonyms = expandDeterministicTitleSynonyms(req.body.targetTitles);
    }

    const updated =
      Object.keys(updates).length > 0
        ? await RoleProfile.findOneAndUpdate(
            { userId: req.user.id },
            { $set: { ...updates, reviewed: req.body.reviewed ?? true } },
            { new: true, runValidators: true }
          ).lean()
        : await RoleProfile.findOne({ userId: req.user.id }).lean();

    return sendSuccess(res, { roleProfile: updated });
  })
);

router.post(
  '/preview-matches',
  validate({ body: updateRoleProfileSchema }),
  asyncHandler(async (req, res) => {
    const base = await getOrGenerateRoleProfile({
      userId: req.user.id,
      userDek: req.userDek,
      useAiSynonyms: false,
    });
    const candidateProfile = {
      ...base,
      ...req.body,
      titleSynonyms:
        req.body.titleSynonyms !== undefined
          ? req.body.titleSynonyms
          : req.body.targetTitles
            ? expandDeterministicTitleSynonyms(req.body.targetTitles)
            : base.titleSynonyms,
    };

    const masterDoc = await Resume.findOne({ userId: req.user.id, isMaster: true }).lean();
    const masterResume = decryptResumeDoc(masterDoc, req.userDek);
    const sampleJobs = getPreviewSampleJobs();

    const evaluated = sampleJobs.map((job) => {
      const hard = evaluateHardFilters({ job, roleProfile: candidateProfile });
      if (!hard.passed) {
        return {
          title: job.title,
          company: job.company,
          location: (job.locations || []).join(', '),
          remoteType: job.remoteType,
          filteredOut: true,
          filterReason: hard.reason,
          filterStage: hard.stage,
          matchScore: 0,
          scoreBreakdown: null,
          whyMatched: [],
          whatsMissing: [hard.reason],
        };
      }
      const scored = scoreJobAgainstRoleProfile({
        job,
        roleProfile: candidateProfile,
        masterResumeText: masterResume?.rawText || '',
      });
      return {
        title: job.title,
        company: job.company,
        location: (job.locations || []).join(', '),
        remoteType: job.remoteType,
        filteredOut: false,
        filterReason: null,
        matchScore: scored.matchScore,
        scoreBreakdown: scored.scoreBreakdown,
        whyMatched: scored.whyMatched,
        whatsMissing: scored.whatsMissing,
      };
    });

    evaluated.sort((a, b) => {
      if (a.filteredOut !== b.filteredOut) return a.filteredOut ? 1 : -1;
      return b.matchScore - a.matchScore;
    });

    return sendSuccess(res, { previews: evaluated });
  })
);

export default router;
