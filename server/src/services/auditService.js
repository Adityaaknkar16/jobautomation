import { AuditLog } from '../models/AuditLog.js';
import { logger } from '../utils/logger.js';

const SENSITIVE_META_KEYS = new Set([
  'password',
  'token',
  'secret',
  'apiKey',
  'rawText',
  'jdText',
  'notes',
  'email',
  'phone',
]);

function sanitizeMetadata(meta) {
  if (!meta || typeof meta !== 'object') return {};
  const clean = {};
  for (const [k, v] of Object.entries(meta)) {
    if (SENSITIVE_META_KEYS.has(k)) continue;
    clean[k] = v;
  }
  return clean;
}

/**
 * Write a structured security/privacy audit entry without throwing on transient logging failures.
 */
export async function recordAuditLog({ userId, action, req = null, metadata = {} }) {
  try {
    await AuditLog.create({
      userId: userId || null,
      action,
      ipAddress: req?.ip || '',
      userAgent: String(req?.get?.('user-agent') || '').slice(0, 240),
      metadata: sanitizeMetadata(metadata),
    });
  } catch (err) {
    logger.warn({ event: 'audit_log_write_failed', action, errMessage: err.message });
  }
}
