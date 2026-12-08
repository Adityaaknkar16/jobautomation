import express from 'express';
import mongoose from 'mongoose';
import { z } from 'zod';
import { ForwardingInboxConfig } from '../../models/ForwardingInboxConfig.js';
import { InboundEmailEvent } from '../../models/InboundEmailEvent.js';
import { Job, JOB_STATUSES } from '../../models/Job.js';
import { Application } from '../../models/Application.js';
import { requireAuth } from '../../middleware/auth.js';
import { validate } from '../../middleware/validate.js';
import { ApiError } from '../../utils/apiError.js';
import { asyncHandler, sendSuccess } from '../../utils/apiResponse.js';
import { decryptInboundEmailDoc, encryptHistoryNote } from '../../services/fieldCrypto.js';
import {
  getOrCreateForwardingInbox,
  processInboundEmailPayload,
  rotateForwardingAddress,
  verifyInboundWebhookSignature,
} from '../../services/forwardingInbox.js';

const router = express.Router();

const webhookSchema = z.object({
  messageId: z.string().trim().min(1).max(300),
  to: z.string().trim().email(),
  from: z.string().trim().email(),
  subject: z.string().max(1000).optional().default(''),
  text: z.string().max(400000).optional().default(''),
  html: z.string().max(400000).optional().default(''),
});

const configUpdateSchema = z.object({
  allowedSenders: z.array(z.string().trim().email().toLowerCase()).max(20).optional(),
  enabled: z.boolean().optional(),
});

const confirmSchema = z.object({
  jobId: z.string().refine((v) => mongoose.isValidObjectId(v), { message: 'Invalid jobId' }),
  status: z.enum(JOB_STATUSES),
});

const idParamSchema = z.object({
  id: z.string().refine((v) => mongoose.isValidObjectId(v), { message: 'Invalid event ID' }),
});

/**
 * Public inbound-email provider webhook (HMAC-SHA256 signed + replay protected).
 * Never accepts unsigned payloads.
 */
router.post(
  '/webhook',
  validate({ body: webhookSchema }),
  asyncHandler(async (req, res) => {
    const timestamp = req.get('x-jobpilot-timestamp');
    const signature = req.get('x-jobpilot-signature');
    const rawBody = req.rawBody ?? JSON.stringify(req.body);

    const valid = verifyInboundWebhookSignature({
      rawBody,
      timestamp,
      signature,
    });
    if (!valid) {
      throw ApiError.unauthorized('Invalid or expired inbound webhook signature.', 'WEBHOOK_SIGNATURE_INVALID');
    }

    const result = await processInboundEmailPayload({
      recipientAddress: req.body.to,
      fromAddress: req.body.from,
      subject: req.body.subject,
      textBody: req.body.text,
      htmlBody: req.body.html,
      messageId: req.body.messageId,
    });

    return sendSuccess(res, result, result.duplicate ? 200 : 201);
  })
);

// Authenticated user routes below
router.use(requireAuth);

router.get(
  '/config',
  asyncHandler(async (req, res) => {
    const config = await getOrCreateForwardingInbox({
      userId: req.user.id,
      dek: req.userDek,
    });
    return sendSuccess(res, { config });
  })
);

router.put(
  '/config',
  validate({ body: configUpdateSchema }),
  asyncHandler(async (req, res) => {
    await getOrCreateForwardingInbox({ userId: req.user.id, dek: req.userDek });

    const updates = {};
    if (req.body.allowedSenders !== undefined) {
      updates.allowedSenders = Array.from(new Set(req.body.allowedSenders));
    }
    if (req.body.enabled !== undefined) {
      updates.enabled = req.body.enabled;
    }

    if (Object.keys(updates).length > 0) {
      await ForwardingInboxConfig.findOneAndUpdate({ userId: req.user.id }, { $set: updates });
    }
    const config = await getOrCreateForwardingInbox({ userId: req.user.id, dek: req.userDek });
    return sendSuccess(res, { config });
  })
);

router.post(
  '/rotate',
  asyncHandler(async (req, res) => {
    const config = await rotateForwardingAddress({
      userId: req.user.id,
      dek: req.userDek,
    });
    return sendSuccess(res, { config });
  })
);

router.get(
  '/',
  asyncHandler(async (req, res) => {
    const filter = { userId: req.user.id };
    if (req.query.reviewState && ['pending', 'confirmed', 'dismissed'].includes(req.query.reviewState)) {
      filter.reviewState = req.query.reviewState;
    }

    const docs = await InboundEmailEvent.find(filter)
      .sort({ receivedAt: -1 })
      .limit(100)
      .lean();

    return sendSuccess(res, {
      events: docs.map((d) => decryptInboundEmailDoc(d, req.userDek)),
    });
  })
);

router.post(
  '/:id/confirm',
  validate({ params: idParamSchema, body: confirmSchema }),
  asyncHandler(async (req, res) => {
    const event = await InboundEmailEvent.findOne({ _id: req.params.id, userId: req.user.id });
    if (!event) throw ApiError.notFound('Inbound email event not found.');

    const job = await Job.findOne({ _id: req.body.jobId, userId: req.user.id });
    if (!job) throw ApiError.notFound('Target job not found.');

    const previousStatus = job.status;
    job.status = req.body.status;
    if (['Applied', 'Interview', 'Offer'].includes(req.body.status) && !job.appliedAt) {
      job.appliedAt = new Date();
    }
    await job.save();

    let app = await Application.findOne({ userId: req.user.id, jobId: job._id });
    if (!app) {
      app = new Application({
        userId: req.user.id,
        jobId: job._id,
        currentStatus: req.body.status,
        history: [],
      });
    }
    app.currentStatus = req.body.status;
    app.history.push({
      fromStatus: previousStatus,
      toStatus: req.body.status,
      noteEncrypted: encryptHistoryNote(
        `Confirmed from forwarding inbox email (${previousStatus} -> ${req.body.status})`,
        req.userDek
      ),
      source: 'manual',
      changedAt: new Date(),
    });
    await app.save();

    event.matchedJobId = job._id;
    event.matchedCompany = job.company;
    event.suggestedStatus = req.body.status;
    event.reviewState = 'confirmed';
    await event.save();

    return sendSuccess(res, {
      event: decryptInboundEmailDoc(event.toObject(), req.userDek),
    });
  })
);

router.post(
  '/:id/dismiss',
  validate({ params: idParamSchema }),
  asyncHandler(async (req, res) => {
    const updated = await InboundEmailEvent.findOneAndUpdate(
      { _id: req.params.id, userId: req.user.id },
      { $set: { reviewState: 'dismissed' } },
      { new: true }
    ).lean();

    if (!updated) throw ApiError.notFound('Inbound email event not found.');
    return sendSuccess(res, { event: decryptInboundEmailDoc(updated, req.userDek) });
  })
);

router.delete(
  '/:id',
  validate({ params: idParamSchema }),
  asyncHandler(async (req, res) => {
    const deleted = await InboundEmailEvent.findOneAndDelete({
      _id: req.params.id,
      userId: req.user.id,
    }).lean();
    if (!deleted) throw ApiError.notFound('Inbound email event not found.');
    return sendSuccess(res, { deletedId: req.params.id });
  })
);

export default router;
