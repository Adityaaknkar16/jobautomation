import crypto from 'node:crypto';
import { env } from '../config/env.js';
import { ForwardingInboxConfig } from '../models/ForwardingInboxConfig.js';
import { InboundEmailEvent } from '../models/InboundEmailEvent.js';
import { Job } from '../models/Job.js';
import { User } from '../models/User.js';
import { ApiError } from '../utils/apiError.js';
import {
  decryptDataKey,
  decryptField,
  encryptField,
  generateOpaqueToken,
  hashOpaqueToken,
} from '../utils/encryption.js';
import { encryptInboundEmailFields } from './fieldCrypto.js';

const REPLAY_WINDOW_MS = 5 * 60 * 1000;

/**
 * Verify HMAC-SHA256 webhook signature (`timestamp.rawBody`) and enforce replay protection.
 */
export function verifyInboundWebhookSignature({
  rawBody,
  timestamp,
  signature,
  secret = env.inboundWebhookSecret,
  nowMs = Date.now(),
}) {
  if (!timestamp || !signature || !secret) return false;
  const tsNum = Number(timestamp);
  if (!Number.isFinite(tsNum)) return false;

  // Accept epoch seconds or milliseconds
  const tsMs = tsNum < 1e12 ? tsNum * 1000 : tsNum;
  if (Math.abs(nowMs - tsMs) > REPLAY_WINDOW_MS) {
    return false;
  }

  const signedPayload = `${timestamp}.${typeof rawBody === 'string' ? rawBody : JSON.stringify(rawBody || {})}`;
  const expected = crypto.createHmac('sha256', secret).update(signedPayload).digest('hex');

  const sigBuf = Buffer.from(String(signature).replace(/^sha256=/i, '').trim(), 'utf8');
  const expBuf = Buffer.from(expected, 'utf8');
  if (sigBuf.length !== expBuf.length) return false;
  return crypto.timingSafeEqual(sigBuf, expBuf);
}

/**
 * Strip all HTML tags, scripts, styles, and tracking pixels (`<img>`), returning safe plain text.
 */
export function stripEmailHtmlAndTrackers(htmlOrText = '') {
  return String(htmlOrText || '')
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<iframe[\s\S]*?<\/iframe>/gi, ' ')
    .replace(/<img\b[^>]*>/gi, ' ')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/(?:p|div|li|tr|h[1-6])>/gi, '\n')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;/gi, "'")
    .replace(/&nbsp;/gi, ' ')
    .replace(/[ \t]+/g, ' ')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

/**
 * Deterministically propose a status suggestion from inbound email subject and text.
 * Never alters job status automatically — requires explicit user confirmation.
 */
export function classifyJobStatusFromEmail({ subject = '', body = '' }) {
  const combined = `${subject}\n${body}`.toLowerCase();

  if (/\b(offer\s+letter|pleased\s+to\s+offer|extending\s+an\s+offer|compensation\s+package|welcome\s+aboard)\b/i.test(combined)) {
    return { suggestedStatus: 'Offer', confidence: 88 };
  }
  if (
    /\b(unfortunately|not\s+be\s+moving\s+forward|decided\s+not\s+to\s+proceed|other\s+candidates|regret\s+to\s+inform|position\s+has\s+been\s+filled)\b/i.test(
      combined
    )
  ) {
    return { suggestedStatus: 'Rejected', confidence: 90 };
  }
  if (
    /\b(interview|schedule\s+a\s+call|technical\s+screen|hiring\s+manager\s+chat|calendar\s+invite|assessment|coding\s+challenge)\b/i.test(
      combined
    )
  ) {
    return { suggestedStatus: 'Interview', confidence: 84 };
  }
  if (/\b(application\s+received|thank\s+you\s+for\s+applying|we\s+received\s+your\s+application)\b/i.test(combined)) {
    return { suggestedStatus: 'Applied', confidence: 82 };
  }

  return { suggestedStatus: null, confidence: 30 };
}

/**
 * Match an inbound email against the user's tracked jobs by company name or domain.
 */
export function matchEmailToTrackedJob({ fromAddress = '', subject = '', body = '', jobs = [] }) {
  const haystack = `${fromAddress}\n${subject}\n${body}`.toLowerCase();
  let bestJob = null;
  let bestScore = 0;

  for (const job of jobs) {
    const comp = String(job.company || '').trim().toLowerCase();
    if (!comp || comp.length < 2) continue;
    let score = 0;
    if (subject.toLowerCase().includes(comp)) score += 60;
    if (fromAddress.toLowerCase().includes(comp.replace(/[^a-z0-9]/g, ''))) score += 30;
    if (haystack.includes(comp)) score += 20;
    if (job.title && haystack.includes(job.title.toLowerCase())) score += 25;

    if (score > bestScore) {
      bestScore = score;
      bestJob = job;
    }
  }

  return bestJob
    ? { job: bestJob, matchConfidence: Math.min(100, bestScore) }
    : { job: null, matchConfidence: 0 };
}

export function extractInboxTokenFromAddress(recipientAddress = '') {
  const localPart = String(recipientAddress || '').split('@')[0].trim();
  return localPart;
}

export async function getOrCreateForwardingInbox({ userId, dek }) {
  let config = await ForwardingInboxConfig.findOne({ userId }).lean();
  if (!config) {
    const { raw, hash } = generateOpaqueToken(18);
    const localPart = `jp_${raw}`;
    const created = await ForwardingInboxConfig.create({
      userId,
      addressTokenHash: hash,
      addressLocalEncrypted: encryptField(localPart, dek),
      allowedSenders: [],
      enabled: true,
    });
    config = created.toObject();
  }

  const local = decryptField(config.addressLocalEncrypted, dek);
  return {
    forwardingAddress: `${local}@${env.inboundEmailDomain}`,
    allowedSenders: config.allowedSenders || [],
    enabled: Boolean(config.enabled),
    updatedAt: config.updatedAt,
  };
}

export async function rotateForwardingAddress({ userId, dek }) {
  const { raw, hash } = generateOpaqueToken(18);
  const localPart = `jp_${raw}`;
  const updated = await ForwardingInboxConfig.findOneAndUpdate(
    { userId },
    {
      $set: {
        addressTokenHash: hash,
        addressLocalEncrypted: encryptField(localPart, dek),
      },
    },
    { new: true, upsert: true }
  ).lean();

  return {
    forwardingAddress: `${localPart}@${env.inboundEmailDomain}`,
    allowedSenders: updated.allowedSenders || [],
    enabled: Boolean(updated.enabled),
  };
}

/**
 * Process an authenticated inbound email webhook, enforcing sender allow-list,
 * HTML/tracker stripping, idempotency by messageId, and field-level encryption.
 */
export async function processInboundEmailPayload({
  recipientAddress,
  fromAddress,
  subject = '',
  textBody = '',
  htmlBody = '',
  messageId,
}) {
  const localToken = extractInboxTokenFromAddress(recipientAddress);
  if (!localToken) {
    throw ApiError.badRequest('Invalid recipient forwarding address.');
  }

  const rawToken = localToken.startsWith('jp_') ? localToken.slice(3) : localToken;
  const tokenHash = hashOpaqueToken(rawToken);
  const config = await ForwardingInboxConfig.findOne({ addressTokenHash: tokenHash }).lean();

  if (!config || !config.enabled) {
    throw ApiError.notFound('Forwarding inbox not found or disabled.');
  }

  const cleanFrom = String(fromAddress || '').trim().toLowerCase();
  const allowed = (config.allowedSenders || []).map((s) => s.trim().toLowerCase()).filter(Boolean);
  if (allowed.length === 0 || !allowed.includes(cleanFrom)) {
    throw ApiError.forbidden(
      'Sender address is not on your forwarding allow-list.',
      'SENDER_NOT_ALLOWED'
    );
  }

  // Idempotent by messageId for webhook retries
  const existing = await InboundEmailEvent.findOne({
    userId: config.userId,
    messageId,
  }).lean();
  if (existing) {
    return { duplicate: true, eventId: String(existing._id) };
  }

  const user = await User.findById(config.userId).select('+dataKeyCiphertext').lean();
  if (!user || user.panicLocked) {
    throw ApiError.forbidden('Account unavailable.');
  }
  const dek = decryptDataKey(user.dataKeyCiphertext);

  const safeText = stripEmailHtmlAndTrackers(textBody || htmlBody || '').slice(0, 50000);
  const safeSubject = stripEmailHtmlAndTrackers(subject || '').slice(0, 500);

  const jobs = await Job.find({ userId: config.userId }).lean();
  const { job: matchedJob, matchConfidence } = matchEmailToTrackedJob({
    fromAddress: cleanFrom,
    subject: safeSubject,
    body: safeText,
    jobs,
  });
  const { suggestedStatus, confidence } = classifyJobStatusFromEmail({
    subject: safeSubject,
    body: safeText,
  });

  const encrypted = encryptInboundEmailFields(
    {
      fromAddress: cleanFrom,
      subject: safeSubject,
      body: safeText,
    },
    dek
  );

  const created = await InboundEmailEvent.create({
    userId: config.userId,
    messageId,
    matchedJobId: matchedJob?._id || null,
    matchedCompany: matchedJob?.company || '',
    suggestedStatus,
    matchConfidence: Math.max(matchConfidence, confidence),
    reviewState: 'pending',
    receivedAt: new Date(),
    ...encrypted,
  });

  return {
    duplicate: false,
    eventId: String(created._id),
    suggestedStatus,
    matchedCompany: matchedJob?.company || '',
  };
}
