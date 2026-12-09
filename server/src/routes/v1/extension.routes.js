import express from 'express';
import mongoose from 'mongoose';
import { z } from 'zod';
import { Profile } from '../../models/Profile.js';
import { Resume } from '../../models/Resume.js';
import { SavedAnswer } from '../../models/SavedAnswer.js';
import { AnswerHistory } from '../../models/AnswerHistory.js';
import { Job } from '../../models/Job.js';
import { Application } from '../../models/Application.js';
import { DealbreakerConfig } from '../../models/DealbreakerConfig.js';
import { requireExtensionAuth } from '../../middleware/extensionAuth.js';
import { validate } from '../../middleware/validate.js';
import { aiLimiter } from '../../middleware/rateLimit.js';
import { ApiError } from '../../utils/apiError.js';
import { asyncHandler, sendSuccess } from '../../utils/apiResponse.js';
import {
  decryptAnswerHistoryDoc,
  decryptJobDoc,
  decryptProfileDoc,
  decryptResumeDoc,
  decryptSavedAnswerDoc,
  encryptAnswerHistoryFields,
  encryptHistoryNote,
  encryptJobFields,
} from '../../services/fieldCrypto.js';
import {
  computeCanonicalUrlHash,
  computeJdFingerprint,
  findDuplicateJobs,
} from '../../services/duplicateDetector.js';
import { compareResumeToJd } from '../../services/resumeTailor.js';
import { normalizeRawJob } from '../../services/discovery/normalizer.js';
import { scoreJobAgainstRoleProfile } from '../../services/discovery/matchingEngine.js';
import { getOrGenerateRoleProfile } from '../../services/discovery/roleProfileService.js';
import { createOrLinkManualJob } from '../../services/storage/userJobRepository.js';
import { analyzeJobQualityFlags } from '../../services/jobQualityFlags.js';
import { evaluateShouldIApply } from '../../services/applyVerdict.js';
import { createPostingSnapshot } from '../../services/postingSnapshot.js';
import {
  detectAnswerConflicts,
  inferConceptKey,
} from '../../services/answerHistoryService.js';
import { readEncryptedResumeFile } from '../../services/encryptedStorage.js';
import { buildAtsSafePdf } from '../../services/documentExport.js';
import { callAiCompletion } from '../../services/aiProvider.js';
import { recordAuditLog } from '../../services/auditService.js';

const router = express.Router();

const safeHttpUrlSchema = z
  .string()
  .trim()
  .max(1000)
  .refine(
    (val) => {
      if (!val) return true;
      try {
        const parsed = new URL(val);
        return parsed.protocol === 'http:' || parsed.protocol === 'https:';
      } catch {
        return false;
      }
    },
    { message: 'Link must be a valid http:// or https:// URL' }
  );

const analyzeJobSchema = z.object({
  url: safeHttpUrlSchema.optional().default(''),
  company: z.string().trim().max(160).optional().default(''),
  title: z.string().trim().max(200).optional().default(''),
  location: z.string().trim().max(160).optional().default(''),
  salaryRangeText: z.string().trim().max(160).optional().default(''),
  jdText: z.string().max(100000).optional().default(''),
  postedDate: z.union([z.null(), z.literal(''), z.coerce.date()]).optional(),
});

const saveJobSchema = z.object({
  company: z.string().trim().min(1, 'Company is required').max(160),
  title: z.string().trim().min(1, 'Job title is required').max(200),
  link: safeHttpUrlSchema.optional().default(''),
  source: z.string().trim().max(100).optional().default('Chrome Extension'),
  location: z.string().trim().max(160).optional().default(''),
  salaryRangeText: z.string().trim().max(160).optional().default(''),
  jdText: z.string().max(100000).optional().default(''),
  postedDate: z.union([z.null(), z.literal(''), z.coerce.date()]).optional(),
  overrideDuplicate: z.boolean().optional().default(false),
});

const suggestAnswerSchema = z.object({
  question: z.string().trim().min(1, 'Question is required').max(1000),
  jobTitle: z.string().trim().max(200).optional().default(''),
  company: z.string().trim().max(160).optional().default(''),
  jdText: z.string().max(50000).optional().default(''),
  useAi: z.boolean().optional().default(false),
  provider: z.union([z.literal(''), z.enum(['openrouter', 'gemini'])]).optional().default(''),
});

const saveAnswerHistorySchema = z.object({
  question: z.string().trim().min(1, 'Question is required').max(500),
  answer: z.string().trim().min(1, 'Answer is required').max(4000),
  company: z.string().trim().max(160).optional().default(''),
  jobId: z
    .union([
      z.null(),
      z.literal(''),
      z.string().refine((v) => mongoose.isValidObjectId(v), { message: 'Invalid jobId' }),
    ])
    .optional(),
});

const idParamSchema = z.object({
  id: z.string().refine((v) => mongoose.isValidObjectId(v), { message: 'Invalid resume ID' }),
});

function matchSavedAnswersForQuestion(questionText, savedAnswers = []) {
  const qLower = String(questionText || '').toLowerCase();
  const qWords = new Set(qLower.replace(/[^a-z0-9\s]/g, ' ').split(/\s+/).filter((w) => w.length > 2));
  const concept = inferConceptKey(questionText);

  const scored = [];
  for (const sa of savedAnswers) {
    const terms = [sa.keyword, ...(sa.aliases || [])].filter(Boolean);
    let score = 0;
    for (const term of terms) {
      const tLower = term.toLowerCase();
      if (qLower.includes(tLower)) score += 60;
      else {
        const tWords = tLower.split(/\s+/).filter((w) => w.length > 2);
        const hits = tWords.filter((w) => qWords.has(w)).length;
        if (hits > 0) score += hits * 18;
      }
    }
    if (concept !== 'general' && inferConceptKey(`${sa.keyword} ${(sa.aliases || []).join(' ')}`) === concept) {
      score += 35;
    }
    if (score > 0) {
      scored.push({ ...sa, matchConfidence: Math.min(100, score) });
    }
  }

  scored.sort((a, b) => b.matchConfidence - a.matchConfidence);
  return scored.slice(0, 5);
}

router.get(
  '/status',
  requireExtensionAuth(),
  asyncHandler(async (req, res) => {
    return sendSuccess(res, {
      connected: true,
      tokenName: req.extensionToken.name,
      scopes: req.extensionToken.scopes,
      user: {
        name: req.user.name,
        privacyMode: req.user.privacyMode,
      },
    });
  })
);

router.get(
  '/autofill-bundle',
  requireExtensionAuth('read:profile'),
  asyncHandler(async (req, res) => {
    const canReadAnswers = req.extensionToken.scopes.includes('read:answers');
    const [profileDoc, resumeDocs, answerDocs] = await Promise.all([
      Profile.findOne({ userId: req.user.id }).lean(),
      Resume.find({ userId: req.user.id }).sort({ isMaster: -1, isBaseVersion: -1, updatedAt: -1 }).lean(),
      canReadAnswers ? SavedAnswer.find({ userId: req.user.id }).sort({ updatedAt: -1 }).lean() : [],
    ]);

    const profile = decryptProfileDoc(profileDoc, req.userDek) || {};
    const resumes = resumeDocs.map((doc) => {
      const dec = decryptResumeDoc(doc, req.userDek);
      return {
        _id: String(doc._id),
        title: dec.title,
        isMaster: Boolean(doc.isMaster),
        isBaseVersion: Boolean(doc.isBaseVersion),
        baseCategory: doc.baseCategory || 'General',
        mimeType: doc.mimeType || 'application/pdf',
        originalFileName: dec.originalFileName || '',
        hasStoredFile: Boolean(doc.encryptedFileKey),
        hasText: Boolean(dec.rawText),
        updatedAt: doc.updatedAt,
      };
    });

    const savedAnswers = canReadAnswers
      ? answerDocs.map((d) => decryptSavedAnswerDoc(d, req.userDek))
      : [];

    return sendSuccess(res, {
      profile,
      resumes,
      savedAnswers,
    });
  })
);

router.get(
  '/resumes/:id/file',
  requireExtensionAuth('read:profile'),
  validate({ params: idParamSchema }),
  asyncHandler(async (req, res) => {
    const resume = await Resume.findOne({ _id: req.params.id, userId: req.user.id }).lean();
    if (!resume) {
      throw ApiError.notFound('Resume not found.');
    }

    const decoded = decryptResumeDoc(resume, req.userDek);
    let buffer;
    let contentType = resume.mimeType || 'application/pdf';
    let filename = decoded.originalFileName || `${decoded.title || 'resume'}.pdf`;

    if (resume.encryptedFileKey) {
      buffer = await readEncryptedResumeFile({
        storageKey: resume.encryptedFileKey,
        dekBuffer: req.userDek,
      });
    } else if (decoded.rawText) {
      buffer = await buildAtsSafePdf({
        rawText: decoded.rawText,
        templateStyle: resume.templateStyle || 'classic',
      });
      contentType = 'application/pdf';
      filename = `${decoded.title || 'resume'}.pdf`;
    } else {
      throw ApiError.badRequest('This resume has no downloadable file or text.');
    }

    const safeName = filename.replace(/[^a-zA-Z0-9._-]+/g, '_').replace(/^_+|_+$/g, '') || 'resume.pdf';

    await recordAuditLog({
      userId: req.user.id,
      action: 'RESUME_DOWNLOADED',
      req,
      metadata: { resumeId: String(resume._id), via: 'extension' },
    });

    res.setHeader('Content-Type', contentType);
    res.setHeader('Content-Disposition', `attachment; filename="${safeName}"`);
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Cache-Control', 'no-store');
    return res.send(buffer);
  })
);

router.post(
  '/jobs/analyze',
  requireExtensionAuth('read:profile'),
  validate({ body: analyzeJobSchema }),
  asyncHandler(async (req, res) => {
    const [existingDocs, profileDoc, masterDoc, dealbreakers, roleProfile] = await Promise.all([
      Job.find({ userId: req.user.id }).lean(),
      Profile.findOne({ userId: req.user.id }).lean(),
      Resume.findOne({ userId: req.user.id, isMaster: true }).lean(),
      DealbreakerConfig.findOne({ userId: req.user.id }).lean(),
      getOrGenerateRoleProfile({ userId: req.user.id, userDek: req.userDek, useAiSynonyms: false }),
    ]);

    const existingJobs = existingDocs.map((d) => decryptJobDoc(d, req.userDek));
    const profile = decryptProfileDoc(profileDoc, req.userDek) || {};
    const masterResume = decryptResumeDoc(masterDoc, req.userDek);

    const duplicateMatches = findDuplicateJobs({
      existingJobs,
      company: req.body.company,
      title: req.body.title,
      link: req.body.url,
      jdText: req.body.jdText,
    });

    const normalized = normalizeRawJob({
      company: req.body.company,
      title: req.body.title,
      location: req.body.location,
      salaryRangeText: req.body.salaryRangeText,
      descriptionText: req.body.jdText,
      applyUrl: req.body.url,
      postedAt: req.body.postedDate || null,
      platform: 'extension',
    });

    const scored = scoreJobAgainstRoleProfile({
      job: normalized,
      roleProfile,
      masterResumeText: masterResume?.rawText || '',
    });

    const match = compareResumeToJd({
      resumeText: masterResume?.rawText || '',
      profileSkills: profile.skills || [],
      jdText: `${req.body.title}\n${req.body.jdText}`,
    });

    const qualityFlags = analyzeJobQualityFlags({
      description: req.body.jdText,
      postedDate: req.body.postedDate || null,
      salaryRangeText: req.body.salaryRangeText,
      repostCount: 1,
    });

    const verdictRes = evaluateShouldIApply({
      job: {
        company: req.body.company,
        title: req.body.title,
        location: req.body.location,
        salaryRangeText: req.body.salaryRangeText,
        jdText: req.body.jdText,
        postedDate: req.body.postedDate || null,
        matchScore: scored.matchScore,
      },
      profile,
      masterResumeText: masterResume?.rawText || '',
      dealbreakers: dealbreakers || {},
      qualityFlags,
    });

    return sendSuccess(res, {
      duplicateDetected: duplicateMatches.length > 0,
      duplicateMatches,
      matchScore: scored.matchScore,
      scoreBreakdown: scored.scoreBreakdown,
      whyMatched: scored.whyMatched,
      whatsMissing: scored.whatsMissing,
      normalizedTitle: normalized.normalizedTitle,
      seniority: normalized.seniority,
      matchedKeywords: match.matchedKeywords || [],
      missingKeywords: match.missingKeywords || [],
      verdict: verdictRes.verdict,
      verdictScore: verdictRes.score,
      verdictReasons: verdictRes.topReasons,
      checks: verdictRes.checks,
      qualityFlags,
    });
  })
);

router.post(
  '/jobs/save',
  requireExtensionAuth('write:jobs'),
  validate({ body: saveJobSchema }),
  asyncHandler(async (req, res) => {
    if (!req.body.overrideDuplicate) {
      const existingDocs = await Job.find({ userId: req.user.id }).lean();
      const existingJobs = existingDocs.map((d) => decryptJobDoc(d, req.userDek));
      const matches = findDuplicateJobs({
        existingJobs,
        company: req.body.company,
        title: req.body.title,
        link: req.body.link,
        jdText: req.body.jdText,
      });
      if (matches.length > 0) {
        throw new ApiError(
          409,
          'DUPLICATE_JOB',
          'A matching job already exists in your JobPilot Tracker.',
          { matches }
        );
      }
    }

    const [masterDoc, roleProfile] = await Promise.all([
      Resume.findOne({ userId: req.user.id, isMaster: true }).lean(),
      getOrGenerateRoleProfile({ userId: req.user.id, userDek: req.userDek, useAiSynonyms: false }),
    ]);
    const masterResume = decryptResumeDoc(masterDoc, req.userDek);
    const normalized = normalizeRawJob({
      company: req.body.company,
      title: req.body.title,
      location: req.body.location,
      salaryRangeText: req.body.salaryRangeText,
      descriptionText: req.body.jdText,
      applyUrl: req.body.link,
      postedAt: req.body.postedDate || null,
      platform: req.body.source || 'Chrome Extension',
    });
    const scored = scoreJobAgainstRoleProfile({
      job: normalized,
      roleProfile,
      masterResumeText: masterResume?.rawText || '',
    });

    const encrypted = encryptJobFields(
      {
        link: req.body.link,
        location: req.body.location,
        jdText: req.body.jdText,
        notes: 'Captured via JobPilot Chrome Extension',
      },
      req.userDek
    );

    const job = await Job.create({
      userId: req.user.id,
      company: req.body.company,
      title: req.body.title,
      source: req.body.source || 'Chrome Extension',
      status: 'Saved',
      matchScore: scored.matchScore,
      postedDate: req.body.postedDate || null,
      salaryRangeText: req.body.salaryRangeText || '',
      canonicalUrlHash: computeCanonicalUrlHash(req.body.link),
      jdFingerprint: computeJdFingerprint(req.body.jdText),
      ...encrypted,
    });

    await Application.create({
      userId: req.user.id,
      jobId: job._id,
      currentStatus: 'Saved',
      history: [
        {
          fromStatus: null,
          toStatus: 'Saved',
          noteEncrypted: encryptHistoryNote('Saved via Chrome Extension (user click)', req.userDek),
          source: 'extension',
          changedAt: new Date(),
        },
      ],
    });

    await createPostingSnapshot({
      userId: req.user.id,
      jobId: job._id,
      company: req.body.company,
      title: req.body.title,
      link: req.body.link,
      jdText: req.body.jdText,
      postedDate: req.body.postedDate || null,
      trigger: 'extension',
      dek: req.userDek,
    });

    // Link/save into separated `user_jobs` & encrypted `manual_jobs` when DB is active or stubbed
    if (mongoose.connection?.readyState === 1) {
      await createOrLinkManualJob({
        userId: req.user.id,
        userDek: req.userDek,
        input: {
          title: req.body.title,
          company: req.body.company,
          link: req.body.link,
          location: req.body.location,
          salaryRangeText: req.body.salaryRangeText,
          jdText: req.body.jdText,
          source: req.body.source || 'Chrome Extension',
          postedDate: req.body.postedDate || null,
          status: 'saved',
        },
        matchScore: scored.matchScore,
      }).catch(() => {});
    }

    return sendSuccess(res, { job: decryptJobDoc(job.toObject(), req.userDek) }, 201);
  })
);

router.post(
  '/answers/suggest',
  requireExtensionAuth('read:answers'),
  aiLimiter,
  validate({ body: suggestAnswerSchema }),
  asyncHandler(async (req, res) => {
    if (req.body.useAi && !req.extensionToken.scopes.includes('ai:answer')) {
      throw ApiError.forbidden(
        'Extension token lacks required scope: ai:answer',
        'INSUFFICIENT_SCOPE'
      );
    }

    const [answerDocs, historyDocs, profileDoc, masterDoc] = await Promise.all([
      SavedAnswer.find({ userId: req.user.id }).lean(),
      AnswerHistory.find({ userId: req.user.id }).sort({ answeredAt: -1 }).lean(),
      Profile.findOne({ userId: req.user.id }).lean(),
      Resume.findOne({ userId: req.user.id, isMaster: true }).lean(),
    ]);

    const savedAnswers = answerDocs.map((d) => decryptSavedAnswerDoc(d, req.userDek));
    const history = historyDocs.map((d) => decryptAnswerHistoryDoc(d, req.userDek));
    const profile = decryptProfileDoc(profileDoc, req.userDek) || {};
    const masterResume = decryptResumeDoc(masterDoc, req.userDek);

    const savedMatches = matchSavedAnswersForQuestion(req.body.question, savedAnswers);
    const conceptKey = inferConceptKey(req.body.question);
    const historyMatches = history
      .filter(
        (h) =>
          (conceptKey !== 'general' && h.conceptKey === conceptKey) ||
          h.question.toLowerCase().includes(req.body.question.toLowerCase().slice(0, 24))
      )
      .slice(0, 5);

    const allConflicts = detectAnswerConflicts({ savedAnswers, history });
    const conflictWarning =
      conceptKey !== 'general'
        ? allConflicts.find((c) => c.conceptKey === conceptKey) || null
        : null;

    let aiSuggestion = '';
    let provider = '';
    let model = '';
    let privacyModeApplied = req.user.privacyMode;

    if (req.body.useAi) {
      const systemPrompt = `You are helping a job applicant draft a clear, truthful answer to an application screening question.
STRICT RULES:
1. Answer ONLY from the candidate's provided profile, Master Resume, and saved Q&A snippets. NEVER fabricate experience, metrics, degrees, or work authorization facts.
2. Keep the answer concise (2-5 sentences unless a longer explanation is clearly asked for) and ready to paste without placeholders.`;

      const userPrompt = `Target Role: ${req.body.jobTitle || 'Role'} at ${req.body.company || 'Company'}
Screening Question: ${req.body.question}

Relevant Saved Q&As:
${savedMatches.map((s) => `- ${s.keyword}: ${s.answer}`).join('\n') || 'None'}

Candidate Summary:
Current Title: ${profile.currentTitle || ''} at ${profile.currentCompany || ''}
Total Experience: ${profile.totalExperience ?? ''} years
Skills: ${(profile.skills || []).join(', ')}
Notice Period: ${profile.noticePeriod || ''}
Willing to Relocate: ${profile.willingToRelocate ? 'Yes' : 'No'}
Work Authorization: ${profile.workAuthorization || ''}

Job Description Excerpt:
${String(req.body.jdText || '').slice(0, 3000)}

Master Resume Excerpt:
${String(masterResume?.rawText || '').slice(0, 5000)}`;

      const aiRes = await callAiCompletion({
        userId: req.user.id,
        userDek: req.userDek,
        privacyMode: req.user.privacyMode,
        profile,
        feature: 'answer',
        systemPrompt,
        userPrompt,
        provider: req.body.provider,
        expectJson: false,
        temperature: 0.3,
      });

      aiSuggestion = String(aiRes.text || '').trim();
      provider = aiRes.provider;
      model = aiRes.model;
      privacyModeApplied = aiRes.privacyModeApplied;
    }

    return sendSuccess(res, {
      conceptKey,
      savedMatches,
      historyMatches,
      conflictWarning,
      aiSuggestion,
      provider,
      model,
      privacyModeApplied,
    });
  })
);

router.post(
  '/answer-history',
  requireExtensionAuth('write:jobs'),
  validate({ body: saveAnswerHistorySchema }),
  asyncHandler(async (req, res) => {
    if (req.body.jobId) {
      const ownedJob = await Job.exists({ _id: req.body.jobId, userId: req.user.id });
      if (!ownedJob) throw ApiError.notFound('Referenced job not found.');
    }
    const conceptKey = inferConceptKey(req.body.question);
    const encrypted = encryptAnswerHistoryFields(
      { question: req.body.question, answer: req.body.answer },
      req.userDek
    );
    const created = await AnswerHistory.create({
      userId: req.user.id,
      conceptKey,
      company: req.body.company || '',
      jobId: req.body.jobId || null,
      source: 'extension',
      answeredAt: new Date(),
      ...encrypted,
    });

    const [historyDocs, answerDocs] = await Promise.all([
      AnswerHistory.find({ userId: req.user.id }).sort({ answeredAt: -1 }).lean(),
      SavedAnswer.find({ userId: req.user.id }).lean(),
    ]);
    const conflicts = detectAnswerConflicts({
      savedAnswers: answerDocs.map((d) => decryptSavedAnswerDoc(d, req.userDek)),
      history: historyDocs.map((d) => decryptAnswerHistoryDoc(d, req.userDek)),
    });

    return sendSuccess(
      res,
      {
        entry: decryptAnswerHistoryDoc(created.toObject(), req.userDek),
        conflicts,
      },
      201
    );
  })
);

export default router;
