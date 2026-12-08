import express from 'express';
import mongoose from 'mongoose';
import { z } from 'zod';
import { env } from '../../config/env.js';
import { ApiKeySecret } from '../../models/ApiKeySecret.js';
import { Profile } from '../../models/Profile.js';
import { Resume } from '../../models/Resume.js';
import { Job } from '../../models/Job.js';
import { EmailDraft, DRAFT_KINDS } from '../../models/EmailDraft.js';
import { CoverLetterSnippet } from '../../models/CoverLetterSnippet.js';
import { requireAuth } from '../../middleware/auth.js';
import { validate } from '../../middleware/validate.js';
import { aiLimiter } from '../../middleware/rateLimit.js';
import { ApiError } from '../../utils/apiError.js';
import { asyncHandler, sendSuccess } from '../../utils/apiResponse.js';
import { encryptField } from '../../utils/encryption.js';
import {
  decryptDraftDoc,
  decryptJobDoc,
  decryptProfileDoc,
  decryptResumeDoc,
  decryptSnippetDoc,
  encryptDraftFields,
  encryptResumeFields,
} from '../../services/fieldCrypto.js';
import { DEFAULT_MODELS, normalizeGeminiModelName } from '../../services/aiProvider.js';
import { suggestBestBaseVersion, tailorResumeWithAI } from '../../services/resumeTailor.js';
import { generateOutreachDraftWithAI } from '../../services/emailGenerator.js';
import { parseResumeSections } from '../../services/resumeParser.js';
import { recordAuditLog } from '../../services/auditService.js';

const router = express.Router();
router.use(requireAuth);

const providerEnum = z.enum(['openrouter', 'gemini']);

const saveKeySchema = z.object({
  provider: providerEnum,
  apiKey: z.string().trim().min(10, 'API key appears too short').max(500),
  defaultModel: z.string().trim().max(120).optional().default(''),
  isPreferred: z.boolean().optional().default(true),
});

const providerParamSchema = z.object({
  provider: providerEnum,
});

const optionalObjectId = z
  .union([
    z.null(),
    z.literal(''),
    z.string().refine((v) => mongoose.isValidObjectId(v), { message: 'Invalid ID' }),
  ])
  .optional();

const suggestBaseSchema = z.object({
  jobId: optionalObjectId,
  jobTitle: z.string().trim().max(200).optional().default(''),
  jdText: z.string().max(100000).optional().default(''),
});

const tailorSchema = z.object({
  jobId: optionalObjectId,
  baseResumeId: optionalObjectId,
  jobTitle: z.string().trim().max(200).optional().default(''),
  company: z.string().trim().max(160).optional().default(''),
  jdText: z.string().max(100000).optional().default(''),
  provider: z.union([z.literal(''), providerEnum]).optional().default(''),
  model: z.string().trim().max(120).optional().default(''),
  saveVersion: z.boolean().optional().default(true),
  templateStyle: z.enum(['classic', 'modern-clean', 'compact']).optional().default('classic'),
});

const emailGenSchema = z.object({
  jobId: optionalObjectId,
  kind: z.enum(DRAFT_KINDS).default('cold_email'),
  style: z.string().trim().max(80).optional().default('concise'),
  language: z.enum(['en', 'hi', 'mr']).optional().default('en'),
  recipientName: z.string().trim().max(120).optional().default(''),
  recipientEmail: z.union([z.literal(''), z.string().trim().email()]).optional().default(''),
  recipientRole: z.string().trim().max(120).optional().default(''),
  company: z.string().trim().max(160).optional().default(''),
  jobTitle: z.string().trim().max(200).optional().default(''),
  jdText: z.string().max(100000).optional().default(''),
  snippetIds: z
    .array(z.string().refine((v) => mongoose.isValidObjectId(v)))
    .max(10)
    .optional()
    .default([]),
  provider: z.union([z.literal(''), providerEnum]).optional().default(''),
  model: z.string().trim().max(120).optional().default(''),
  saveDraft: z.boolean().optional().default(true),
});

// --- Encrypted API Key Vault (never returns saved keys to client) ---

router.get(
  '/keys',
  asyncHandler(async (req, res) => {
    const keys = await ApiKeySecret.find({ userId: req.user.id, revokedAt: null }).lean();

    return sendSuccess(res, {
      keys: keys.map((k) => ({
        provider: k.provider,
        last4: k.last4,
        defaultModel:
          k.provider === 'gemini'
            ? normalizeGeminiModelName(k.defaultModel || DEFAULT_MODELS.gemini)
            : k.defaultModel || DEFAULT_MODELS[k.provider],
        isPreferred: Boolean(k.isPreferred),
        updatedAt: k.updatedAt,
      })),
      envFallbackAvailable: {
        openrouter: Boolean(env.openrouterApiKey),
        gemini: Boolean(env.geminiApiKey),
      },
      defaultModels: DEFAULT_MODELS,
    });
  })
);

router.put(
  '/keys',
  validate({ body: saveKeySchema }),
  asyncHandler(async (req, res) => {
    const { provider, apiKey, defaultModel, isPreferred } = req.body;
    const last4 = apiKey.slice(-4);
    const apiKeyEncrypted = encryptField(apiKey, req.userDek);

    if (isPreferred) {
      await ApiKeySecret.updateMany(
        { userId: req.user.id, provider: { $ne: provider } },
        { $set: { isPreferred: false } }
      );
    }

    const resolvedDefaultModel =
      provider === 'gemini'
        ? normalizeGeminiModelName(defaultModel || DEFAULT_MODELS.gemini)
        : defaultModel || DEFAULT_MODELS[provider];

    const saved = await ApiKeySecret.findOneAndUpdate(
      { userId: req.user.id, provider },
      {
        $set: {
          apiKeyEncrypted,
          last4,
          defaultModel: resolvedDefaultModel,
          isPreferred,
          revokedAt: null,
        },
      },
      { new: true, upsert: true, runValidators: true }
    ).lean();

    await recordAuditLog({
      userId: req.user.id,
      action: 'AI_KEY_SAVED',
      req,
      metadata: { provider, last4 },
    });

    return sendSuccess(res, {
      key: {
        provider: saved.provider,
        last4: saved.last4,
        defaultModel: saved.defaultModel,
        isPreferred: Boolean(saved.isPreferred),
        updatedAt: saved.updatedAt,
      },
    });
  })
);

router.delete(
  '/keys/:provider',
  validate({ params: providerParamSchema }),
  asyncHandler(async (req, res) => {
    await ApiKeySecret.deleteOne({ userId: req.user.id, provider: req.params.provider });
    await recordAuditLog({
      userId: req.user.id,
      action: 'AI_KEY_DELETED',
      req,
      metadata: { provider: req.params.provider },
    });
    return sendSuccess(res, { deletedProvider: req.params.provider });
  })
);

// --- Base Version Suggestion ---

router.post(
  '/suggest-base',
  validate({ body: suggestBaseSchema }),
  asyncHandler(async (req, res) => {
    let jdText = req.body.jdText;
    let jobTitle = req.body.jobTitle;

    if (req.body.jobId) {
      const jobDoc = await Job.findOne({ _id: req.body.jobId, userId: req.user.id }).lean();
      if (!jobDoc) throw ApiError.notFound('Job not found.');
      const job = decryptJobDoc(jobDoc, req.userDek);
      jdText = jdText || job.jdText;
      jobTitle = jobTitle || job.title;
    }

    const resumeDocs = await Resume.find({
      userId: req.user.id,
      $or: [{ isMaster: true }, { isBaseVersion: true }],
    }).lean();

    const baseResumes = resumeDocs.map((d) => decryptResumeDoc(d, req.userDek));
    const suggestion = suggestBestBaseVersion({ jdText, jobTitle, baseResumes });
    return sendSuccess(res, suggestion);
  })
);

// --- Resume Tailoring ---

router.post(
  '/tailor',
  aiLimiter,
  validate({ body: tailorSchema }),
  asyncHandler(async (req, res) => {
    const [profileDoc, masterDoc] = await Promise.all([
      Profile.findOne({ userId: req.user.id }).lean(),
      Resume.findOne({ userId: req.user.id, isMaster: true }).lean(),
    ]);

    if (!masterDoc) {
      throw ApiError.badRequest(
        'Please upload or save your Master Resume before tailoring.',
        undefined,
        'MASTER_RESUME_MISSING'
      );
    }

    const profile = decryptProfileDoc(profileDoc, req.userDek) || {};
    const masterResume = decryptResumeDoc(masterDoc, req.userDek);

    let baseResume = masterResume;
    if (req.body.baseResumeId) {
      const baseDoc = await Resume.findOne({
        _id: req.body.baseResumeId,
        userId: req.user.id,
      }).lean();
      if (!baseDoc) throw ApiError.notFound('Selected base resume not found.');
      baseResume = decryptResumeDoc(baseDoc, req.userDek);
    }

    let job = null;
    let jdText = req.body.jdText;
    let jobTitle = req.body.jobTitle;
    let company = req.body.company;

    if (req.body.jobId) {
      const jobDoc = await Job.findOne({ _id: req.body.jobId, userId: req.user.id });
      if (!jobDoc) throw ApiError.notFound('Job not found.');
      job = jobDoc;
      const decryptedJob = decryptJobDoc(jobDoc.toObject(), req.userDek);
      jdText = jdText || decryptedJob.jdText;
      jobTitle = jobTitle || decryptedJob.title;
      company = company || decryptedJob.company;
    }

    if (!jdText || jdText.trim().length < 20) {
      throw ApiError.badRequest('Please provide a job description (at least 20 characters).');
    }

    const result = await tailorResumeWithAI({
      userId: req.user.id,
      userDek: req.userDek,
      privacyMode: req.user.privacyMode,
      profile,
      masterResume,
      baseResume,
      jdText,
      jobTitle,
      company,
      provider: req.body.provider,
      model: req.body.model,
    });

    let savedResume = null;
    if (req.body.saveVersion) {
      const structured = parseResumeSections(result.tailoredText);
      const encrypted = encryptResumeFields(
        {
          rawText: result.tailoredText,
          structured,
        },
        req.userDek
      );

      const title = `${company || 'Tailored'} — ${jobTitle || 'Role'}`.slice(0, 150);
      const created = await Resume.create({
        userId: req.user.id,
        isMaster: false,
        isBaseVersion: false,
        baseCategory: baseResume.baseCategory || 'General',
        templateStyle: req.body.templateStyle,
        title,
        jobId: job ? job._id : null,
        ...encrypted,
        tailorMeta: {
          matchScore: result.matchScore,
          matchedKeywords: result.matchedKeywords,
          missingKeywords: result.missingKeywords,
          supportedMissingKeywords: result.supportedMissingKeywords,
          provider: result.provider,
          model: result.model,
        },
      });

      if (job) {
        job.linkedResumeVersionId = created._id;
        job.matchScore = result.matchScore;
        await job.save();
      }

      savedResume = decryptResumeDoc(created.toObject(), req.userDek);
    }

    await recordAuditLog({
      userId: req.user.id,
      action: 'RESUME_TAILORED',
      req,
      metadata: {
        jobId: job ? String(job._id) : null,
        provider: result.provider,
        model: result.model,
      },
    });

    return sendSuccess(res, {
      ...result,
      savedResume,
    });
  })
);

// --- Outreach & Cover Letter Generation ---

router.post(
  '/email',
  aiLimiter,
  validate({ body: emailGenSchema }),
  asyncHandler(async (req, res) => {
    const [profileDoc, masterDoc] = await Promise.all([
      Profile.findOne({ userId: req.user.id }).lean(),
      Resume.findOne({ userId: req.user.id, isMaster: true }).lean(),
    ]);

    if (!masterDoc) {
      throw ApiError.badRequest(
        'Please upload or save your Master Resume first.',
        undefined,
        'MASTER_RESUME_MISSING'
      );
    }

    const profile = decryptProfileDoc(profileDoc, req.userDek) || {};
    const masterResume = decryptResumeDoc(masterDoc, req.userDek);

    let jobData = {
      company: req.body.company,
      title: req.body.jobTitle,
      jdText: req.body.jdText,
    };

    if (req.body.jobId) {
      const jobDoc = await Job.findOne({ _id: req.body.jobId, userId: req.user.id }).lean();
      if (!jobDoc) throw ApiError.notFound('Job not found.');
      const decryptedJob = decryptJobDoc(jobDoc, req.userDek);
      jobData = {
        company: jobData.company || decryptedJob.company,
        title: jobData.title || decryptedJob.title,
        jdText: jobData.jdText || decryptedJob.jdText,
      };
    }

    let snippets = [];
    if (req.body.snippetIds.length > 0) {
      const snippetDocs = await CoverLetterSnippet.find({
        _id: { $in: req.body.snippetIds },
        userId: req.user.id,
      }).lean();
      snippets = snippetDocs.map((s) => decryptSnippetDoc(s, req.userDek));
      await CoverLetterSnippet.updateMany(
        { _id: { $in: snippetDocs.map((s) => s._id) }, userId: req.user.id },
        { $inc: { usageCount: 1 } }
      );
    }

    const generated = await generateOutreachDraftWithAI({
      userId: req.user.id,
      userDek: req.userDek,
      privacyMode: req.user.privacyMode,
      profile,
      masterResumeText: masterResume.rawText,
      job: jobData,
      kind: req.body.kind,
      style: req.body.style,
      recipientName: req.body.recipientName,
      recipientRole: req.body.recipientRole,
      snippets,
      language: req.body.language,
      provider: req.body.provider,
      model: req.body.model,
    });

    let savedDraft = null;
    if (req.body.saveDraft) {
      if (!String(generated.body || '').trim()) {
        throw new ApiError(
          502,
          'AI_EMPTY_RESPONSE',
          'AI returned an empty draft body. Please try generating again.'
        );
      }
      const encrypted = encryptDraftFields(
        {
          recipientName: req.body.recipientName,
          recipientEmail: req.body.recipientEmail,
          subject: generated.subject,
          body: generated.body,
        },
        req.userDek
      );
      const created = await EmailDraft.create({
        userId: req.user.id,
        jobId: req.body.jobId || null,
        kind: req.body.kind,
        style: req.body.style,
        language: req.body.language,
        status: 'draft',
        provider: generated.provider,
        model: generated.model,
        ...encrypted,
      });
      savedDraft = decryptDraftDoc(created.toObject(), req.userDek);
    }

    return sendSuccess(res, {
      ...generated,
      draft: savedDraft,
    });
  })
);

export default router;
