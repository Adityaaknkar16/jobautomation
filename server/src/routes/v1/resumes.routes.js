import express from 'express';
import mongoose from 'mongoose';
import multer from 'multer';
import { z } from 'zod';
import { Resume } from '../../models/Resume.js';
import { Job } from '../../models/Job.js';
import { requireAuth } from '../../middleware/auth.js';
import { validate } from '../../middleware/validate.js';
import { ApiError } from '../../utils/apiError.js';
import { asyncHandler, sendSuccess } from '../../utils/apiResponse.js';
import {
  extractTextFromResumeBuffer,
  normalizeResumeText,
  parseResumeSections,
} from '../../services/resumeParser.js';
import { decryptJobDoc, decryptResumeDoc, encryptResumeFields } from '../../services/fieldCrypto.js';
import {
  deleteEncryptedResumeFile,
  readEncryptedResumeFile,
  saveEncryptedResumeFile,
} from '../../services/encryptedStorage.js';
import { signFileDownloadToken, verifyFileDownloadToken } from '../../utils/encryption.js';
import { recordAuditLog } from '../../services/auditService.js';
import { analyzeResumeForAts, buildAtsFixedResumeText } from '../../services/atsChecker.js';

const router = express.Router();
router.use(requireAuth);

const upload = multer({
  storage: multer.memoryStorage(),
  limits: {
    fileSize: 5 * 1024 * 1024,
  },
});

const updateMasterSchema = z.object({
  title: z.string().trim().min(1).max(160).optional(),
  baseCategory: z.string().trim().min(1).max(60).optional(),
  templateStyle: z.enum(['classic', 'modern-clean', 'compact']).optional(),
  rawText: z.string().trim().min(10, 'Resume text must be at least 10 characters').max(100000),
});

const createBaseVersionSchema = z.object({
  title: z.string().trim().min(1, 'Title is required').max(160),
  baseCategory: z.string().trim().min(1).max(60).default('Backend'),
  templateStyle: z.enum(['classic', 'modern-clean', 'compact']).optional().default('classic'),
  rawText: z.string().trim().min(10, 'Resume text must be at least 10 characters').max(100000),
});

const atsFixSchema = z.object({
  resumeId: z
    .union([
      z.null(),
      z.literal(''),
      z.string().refine((v) => mongoose.isValidObjectId(v), { message: 'Invalid resumeId' }),
    ])
    .optional(),
  rawText: z.string().max(100000).optional(),
  title: z.string().trim().max(160).optional(),
  templateStyle: z.enum(['classic', 'modern-clean', 'compact']).optional().default('classic'),
  saveVersion: z.boolean().optional().default(true),
});

const idParamSchema = z.object({
  id: z.string().refine((v) => mongoose.isValidObjectId(v), { message: 'Invalid resume ID' }),
});

const downloadQuerySchema = z.object({
  exp: z.string().min(1),
  sig: z.string().min(16),
});

router.get(
  '/',
  asyncHandler(async (req, res) => {
    const docs = await Resume.find({ userId: req.user.id })
      .populate('jobId', 'company title status')
      .sort({ isMaster: -1, isBaseVersion: -1, updatedAt: -1 })
      .lean();

    const resumes = docs.map((d) => ({
      ...decryptResumeDoc(d, req.userDek),
      job: d.jobId && typeof d.jobId === 'object' ? d.jobId : null,
    }));
    const master = resumes.find((r) => r.isMaster) || null;
    const baseVersions = resumes.filter((r) => !r.isMaster && r.isBaseVersion);
    const tailoredVersions = resumes.filter((r) => !r.isMaster && !r.isBaseVersion);

    return sendSuccess(res, {
      master,
      baseVersions,
      tailoredVersions,
      versions: resumes.filter((r) => !r.isMaster),
      resumes,
    });
  })
);

router.get(
  '/master',
  asyncHandler(async (req, res) => {
    const doc = await Resume.findOne({ userId: req.user.id, isMaster: true }).lean();
    return sendSuccess(res, { resume: doc ? decryptResumeDoc(doc, req.userDek) : null });
  })
);

router.post(
  '/master/upload',
  upload.single('file'),
  asyncHandler(async (req, res) => {
    if (!req.file) {
      throw ApiError.badRequest('Please select a PDF or DOCX file to upload.', undefined, 'NO_FILE');
    }

    const { text: rawText, fileType } = await extractTextFromResumeBuffer({
      buffer: req.file.buffer,
      originalName: req.file.originalname,
      mimeType: req.file.mimetype,
    });

    const structured = parseResumeSections(rawText);
    const title = req.body?.title?.trim() || 'Master Resume';

    const existing = await Resume.findOne({ userId: req.user.id, isMaster: true });
    const oldFileKey = existing?.encryptedFileKey || '';

    const { storageKey } = await saveEncryptedResumeFile({
      buffer: req.file.buffer,
      dekBuffer: req.userDek,
    });

    const mimeType =
      fileType === 'pdf'
        ? 'application/pdf'
        : 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';

    const encryptedFields = encryptResumeFields(
      {
        originalFileName: req.file.originalname,
        rawText,
        structured,
      },
      req.userDek
    );

    const saved = await Resume.findOneAndUpdate(
      { userId: req.user.id, isMaster: true },
      {
        $set: {
          userId: req.user.id,
          isMaster: true,
          isBaseVersion: true,
          title,
          mimeType,
          encryptedFileKey: storageKey,
          ...encryptedFields,
        },
      },
      { new: true, upsert: true, runValidators: true }
    ).lean();

    if (oldFileKey && oldFileKey !== storageKey) {
      await deleteEncryptedResumeFile(oldFileKey);
    }

    await recordAuditLog({
      userId: req.user.id,
      action: 'RESUME_UPLOADED',
      req,
      metadata: { resumeId: String(saved._id), fileType },
    });

    return sendSuccess(res, { resume: decryptResumeDoc(saved, req.userDek) }, 201);
  })
);

router.put(
  '/master',
  validate({ body: updateMasterSchema }),
  asyncHandler(async (req, res) => {
    const normalized = normalizeResumeText(req.body.rawText);
    const structured = parseResumeSections(normalized);
    const encryptedFields = encryptResumeFields({ rawText: normalized, structured }, req.userDek);

    const existing = await Resume.findOne({ userId: req.user.id, isMaster: true });
    if (existing) {
      if (req.body.title) existing.title = req.body.title;
      if (req.body.baseCategory) existing.baseCategory = req.body.baseCategory;
      if (req.body.templateStyle) existing.templateStyle = req.body.templateStyle;
      existing.isBaseVersion = true;
      existing.rawTextEncrypted = encryptedFields.rawTextEncrypted;
      existing.structuredEncrypted = encryptedFields.structuredEncrypted;
      await existing.save();

      await recordAuditLog({
        userId: req.user.id,
        action: 'RESUME_UPDATED',
        req,
        metadata: { resumeId: String(existing._id) },
      });

      return sendSuccess(res, { resume: decryptResumeDoc(existing.toObject(), req.userDek) });
    }

    const created = await Resume.create({
      userId: req.user.id,
      isMaster: true,
      isBaseVersion: true,
      title: req.body.title || 'Master Resume',
      baseCategory: req.body.baseCategory || 'General',
      templateStyle: req.body.templateStyle || 'classic',
      ...encryptedFields,
    });

    await recordAuditLog({
      userId: req.user.id,
      action: 'RESUME_UPDATED',
      req,
      metadata: { resumeId: String(created._id) },
    });

    return sendSuccess(res, { resume: decryptResumeDoc(created.toObject(), req.userDek) }, 201);
  })
);

// --- Additional Base Versions (Backend, Full-Stack, Data, etc.) ---

router.post(
  '/base',
  validate({ body: createBaseVersionSchema }),
  asyncHandler(async (req, res) => {
    const normalized = normalizeResumeText(req.body.rawText);
    const structured = parseResumeSections(normalized);
    const encryptedFields = encryptResumeFields({ rawText: normalized, structured }, req.userDek);

    const created = await Resume.create({
      userId: req.user.id,
      isMaster: false,
      isBaseVersion: true,
      title: req.body.title,
      baseCategory: req.body.baseCategory,
      templateStyle: req.body.templateStyle,
      ...encryptedFields,
    });

    return sendSuccess(res, { resume: decryptResumeDoc(created.toObject(), req.userDek) }, 201);
  })
);

// --- ATS Resume Checker & Fixer ---

router.post(
  '/ats-check',
  upload.single('file'),
  asyncHandler(async (req, res) => {
    let rawText = typeof req.body?.rawText === 'string' ? req.body.rawText : '';
    let buffer = null;
    let fileType = null;
    let jdText = typeof req.body?.jdText === 'string' ? req.body.jdText : '';

    if (req.file) {
      const parsed = await extractTextFromResumeBuffer({
        buffer: req.file.buffer,
        originalName: req.file.originalname,
        mimeType: req.file.mimetype,
      });
      rawText = parsed.text;
      buffer = req.file.buffer;
      fileType = parsed.fileType;
    } else if (req.body?.resumeId && mongoose.isValidObjectId(req.body.resumeId)) {
      const doc = await Resume.findOne({ _id: req.body.resumeId, userId: req.user.id }).lean();
      if (!doc) throw ApiError.notFound('Resume not found.');
      const decoded = decryptResumeDoc(doc, req.userDek);
      rawText = rawText || decoded.rawText;
      if (doc.encryptedFileKey) {
        try {
          buffer = await readEncryptedResumeFile({
            storageKey: doc.encryptedFileKey,
            dekBuffer: req.userDek,
          });
          fileType = doc.mimeType?.includes('wordprocessingml') ? 'docx' : 'pdf';
        } catch {
          // Proceed with text analysis if binary was removed
        }
      }
    }

    if (req.body?.jobId && mongoose.isValidObjectId(req.body.jobId) && !jdText) {
      const jobDoc = await Job.findOne({ _id: req.body.jobId, userId: req.user.id }).lean();
      if (!jobDoc) throw ApiError.notFound('Job not found.');
      jdText = decryptJobDoc(jobDoc, req.userDek).jdText;
    }

    if (!rawText.trim()) {
      throw ApiError.badRequest('Upload a PDF/DOCX, choose a saved resume, or paste resume text.');
    }

    const report = analyzeResumeForAts({ rawText, buffer, fileType, jdText });
    return sendSuccess(res, report);
  })
);

router.post(
  '/ats-fix',
  validate({ body: atsFixSchema }),
  asyncHandler(async (req, res) => {
    let rawText = req.body.rawText || '';
    let baseTitle = req.body.title || 'ATS-Safe Resume';

    if (req.body.resumeId) {
      const doc = await Resume.findOne({ _id: req.body.resumeId, userId: req.user.id }).lean();
      if (!doc) throw ApiError.notFound('Resume not found.');
      const decoded = decryptResumeDoc(doc, req.userDek);
      rawText = rawText || decoded.rawText;
      if (!req.body.title) {
        baseTitle = `${decoded.title} (ATS-Safe)`;
      }
    }

    if (!rawText.trim()) {
      throw ApiError.badRequest('No resume text provided to normalize.');
    }

    const fixedText = buildAtsFixedResumeText(rawText);
    const atsReport = analyzeResumeForAts({ rawText: fixedText });

    let savedResume = null;
    if (req.body.saveVersion) {
      const structured = parseResumeSections(fixedText);
      const encrypted = encryptResumeFields({ rawText: fixedText, structured }, req.userDek);
      const created = await Resume.create({
        userId: req.user.id,
        isMaster: false,
        isBaseVersion: false,
        baseCategory: 'General',
        templateStyle: req.body.templateStyle,
        title: baseTitle.slice(0, 150),
        ...encrypted,
      });
      savedResume = decryptResumeDoc(created.toObject(), req.userDek);
    }

    return sendSuccess(res, {
      fixedText,
      atsReport,
      resume: savedResume,
    });
  })
);

router.put(
  '/:id',
  validate({ params: idParamSchema, body: updateMasterSchema }),
  asyncHandler(async (req, res) => {
    const resume = await Resume.findOne({ _id: req.params.id, userId: req.user.id });
    if (!resume) throw ApiError.notFound('Resume not found.');

    const normalized = normalizeResumeText(req.body.rawText);
    const structured = parseResumeSections(normalized);
    const encryptedFields = encryptResumeFields({ rawText: normalized, structured }, req.userDek);

    if (req.body.title) resume.title = req.body.title;
    if (req.body.baseCategory) resume.baseCategory = req.body.baseCategory;
    if (req.body.templateStyle) resume.templateStyle = req.body.templateStyle;
    resume.rawTextEncrypted = encryptedFields.rawTextEncrypted;
    resume.structuredEncrypted = encryptedFields.structuredEncrypted;
    await resume.save();

    return sendSuccess(res, { resume: decryptResumeDoc(resume.toObject(), req.userDek) });
  })
);

router.get(
  '/:id/file-url',
  validate({ params: idParamSchema }),
  asyncHandler(async (req, res) => {
    const resume = await Resume.findOne({ _id: req.params.id, userId: req.user.id }).lean();
    if (!resume) throw ApiError.notFound('Resume not found.');
    if (!resume.encryptedFileKey) {
      throw ApiError.notFound('No uploaded binary file stored for this resume.');
    }

    const { exp, sig } = signFileDownloadToken({
      userId: req.user.id,
      resumeId: String(resume._id),
      ttlSeconds: 60,
    });

    return sendSuccess(res, {
      downloadPath: `/api/v1/resumes/${resume._id}/download?exp=${exp}&sig=${sig}`,
      expiresAt: new Date(exp * 1000).toISOString(),
    });
  })
);

router.get(
  '/:id/download',
  validate({ params: idParamSchema, query: downloadQuerySchema }),
  asyncHandler(async (req, res) => {
    const valid = verifyFileDownloadToken({
      userId: req.user.id,
      resumeId: req.params.id,
      exp: req.query.exp,
      sig: req.query.sig,
    });

    if (!valid) {
      throw ApiError.forbidden('Download signature is invalid or expired.', 'INVALID_DOWNLOAD_SIG');
    }

    const resume = await Resume.findOne({ _id: req.params.id, userId: req.user.id }).lean();
    if (!resume || !resume.encryptedFileKey) {
      throw ApiError.notFound('Encrypted resume file not found.');
    }

    const decryptedBuffer = await readEncryptedResumeFile({
      storageKey: resume.encryptedFileKey,
      dekBuffer: req.userDek,
    });

    const decoded = decryptResumeDoc(resume, req.userDek);
    const safeDownloadName = (decoded.originalFileName || 'resume.pdf').replace(/[^a-zA-Z0-9._-]/g, '_');

    await recordAuditLog({
      userId: req.user.id,
      action: 'RESUME_DOWNLOADED',
      req,
      metadata: { resumeId: String(resume._id) },
    });

    res.setHeader('Content-Type', resume.mimeType || 'application/octet-stream');
    res.setHeader('Content-Disposition', `attachment; filename="${safeDownloadName}"`);
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Cache-Control', 'no-store');
    return res.send(decryptedBuffer);
  })
);

router.get(
  '/:id',
  validate({ params: idParamSchema }),
  asyncHandler(async (req, res) => {
    const resume = await Resume.findOne({
      _id: req.params.id,
      userId: req.user.id,
    })
      .populate('jobId', 'company title status')
      .lean();

    if (!resume) {
      throw ApiError.notFound('Resume not found.');
    }
    return sendSuccess(res, { resume: decryptResumeDoc(resume, req.userDek) });
  })
);

router.delete(
  '/:id',
  validate({ params: idParamSchema }),
  asyncHandler(async (req, res) => {
    const deleted = await Resume.findOneAndDelete({
      _id: req.params.id,
      userId: req.user.id,
    }).lean();

    if (!deleted) {
      throw ApiError.notFound('Resume not found.');
    }

    if (deleted.encryptedFileKey) {
      await deleteEncryptedResumeFile(deleted.encryptedFileKey);
    }

    await Job.updateMany(
      { userId: req.user.id, linkedResumeVersionId: deleted._id },
      { $set: { linkedResumeVersionId: null } }
    );

    await recordAuditLog({
      userId: req.user.id,
      action: 'RESUME_DELETED',
      req,
      metadata: { resumeId: req.params.id },
    });

    return sendSuccess(res, { deletedId: req.params.id });
  })
);

export default router;
