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
import { decryptResumeDoc, encryptResumeFields } from '../../services/fieldCrypto.js';
import {
  deleteEncryptedResumeFile,
  readEncryptedResumeFile,
  saveEncryptedResumeFile,
} from '../../services/encryptedStorage.js';
import { signFileDownloadToken, verifyFileDownloadToken } from '../../utils/encryption.js';
import { recordAuditLog } from '../../services/auditService.js';

const router = express.Router();
router.use(requireAuth);

const upload = multer({
  storage: multer.memoryStorage(),
  limits: {
    fileSize: 5 * 1024 * 1024, // 5 MB strict limit
  },
});

const updateMasterSchema = z.object({
  title: z.string().trim().min(1).max(160).optional(),
  baseCategory: z.string().trim().min(1).max(60).optional(),
  rawText: z.string().trim().min(10, 'Resume text must be at least 10 characters').max(100000),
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
      .sort({ isMaster: -1, updatedAt: -1 })
      .lean();

    const resumes = docs.map((d) => decryptResumeDoc(d, req.userDek));
    const master = resumes.find((r) => r.isMaster) || null;
    const versions = resumes.filter((r) => !r.isMaster);

    return sendSuccess(res, { master, versions, resumes });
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
      title: req.body.title || 'Master Resume',
      baseCategory: req.body.baseCategory || 'General',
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
