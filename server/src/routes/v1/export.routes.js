import express from 'express';
import mongoose from 'mongoose';
import { z } from 'zod';
import { Resume } from '../../models/Resume.js';
import { requireAuth } from '../../middleware/auth.js';
import { validate } from '../../middleware/validate.js';
import { ApiError } from '../../utils/apiError.js';
import { asyncHandler } from '../../utils/apiResponse.js';
import { decryptResumeDoc } from '../../services/fieldCrypto.js';
import { buildAtsSafeDocx, buildAtsSafePdf } from '../../services/documentExport.js';
import { recordAuditLog } from '../../services/auditService.js';

const router = express.Router();
router.use(requireAuth);

const exportSchema = z.object({
  resumeId: z
    .union([
      z.null(),
      z.literal(''),
      z.string().refine((v) => mongoose.isValidObjectId(v), { message: 'Invalid resumeId' }),
    ])
    .optional(),
  rawText: z.string().max(100000).optional(),
  title: z.string().trim().max(160).optional(),
  templateStyle: z.enum(['classic', 'modern-clean', 'compact']).optional(),
});

async function resolveExportSource(req) {
  let rawText = req.body.rawText || '';
  let title = req.body.title || 'resume';
  let templateStyle = req.body.templateStyle || 'classic';

  if (req.body.resumeId) {
    const doc = await Resume.findOne({
      _id: req.body.resumeId,
      userId: req.user.id,
    }).lean();
    if (!doc) throw ApiError.notFound('Resume not found.');
    const decrypted = decryptResumeDoc(doc, req.userDek);
    rawText = rawText || decrypted.rawText;
    title = req.body.title || decrypted.title || 'resume';
    templateStyle = req.body.templateStyle || decrypted.templateStyle || 'classic';
  }

  if (!rawText.trim()) {
    throw ApiError.badRequest('No resume text provided to export.');
  }

  const safeFilename = title.replace(/[^a-zA-Z0-9._-]+/g, '_').replace(/^_+|_+$/g, '') || 'resume';
  return { rawText, safeFilename, templateStyle };
}

router.post(
  '/pdf',
  validate({ body: exportSchema }),
  asyncHandler(async (req, res) => {
    const { rawText, safeFilename, templateStyle } = await resolveExportSource(req);
    const pdfBuffer = await buildAtsSafePdf({ rawText, templateStyle });

    await recordAuditLog({
      userId: req.user.id,
      action: 'RESUME_EXPORTED_PDF',
      req,
      metadata: { templateStyle },
    });

    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Disposition', `attachment; filename="${safeFilename}.pdf"`);
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Cache-Control', 'no-store');
    return res.send(pdfBuffer);
  })
);

router.post(
  '/docx',
  validate({ body: exportSchema }),
  asyncHandler(async (req, res) => {
    const { rawText, safeFilename, templateStyle } = await resolveExportSource(req);
    const docxBuffer = await buildAtsSafeDocx({ rawText, templateStyle });

    await recordAuditLog({
      userId: req.user.id,
      action: 'RESUME_EXPORTED_DOCX',
      req,
      metadata: { templateStyle },
    });

    res.setHeader(
      'Content-Type',
      'application/vnd.openxmlformats-officedocument.wordprocessingml.document'
    );
    res.setHeader('Content-Disposition', `attachment; filename="${safeFilename}.docx"`);
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Cache-Control', 'no-store');
    return res.send(docxBuffer);
  })
);

export default router;
