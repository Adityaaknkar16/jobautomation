import crypto from 'node:crypto';
import { env } from '../config/env.js';
import { User } from '../models/User.js';
import { Session } from '../models/Session.js';
import { ExtensionToken } from '../models/ExtensionToken.js';
import { OAuthToken } from '../models/OAuthToken.js';
import { ApiKeySecret } from '../models/ApiKeySecret.js';
import { WebAuthnChallenge } from '../models/WebAuthnChallenge.js';
import { decryptDataKey, decryptField, generateOpaqueToken } from '../utils/encryption.js';
import { sendTransactionalEmail } from './mailer.js';
import { recordAuditLog } from './auditService.js';

export function summarizeUserAgent(ua = '') {
  const raw = String(ua || 'Unknown device');
  const browser = raw.includes('Edg/')
    ? 'Edge'
    : raw.includes('Chrome/')
      ? 'Chrome'
      : raw.includes('Firefox/')
        ? 'Firefox'
        : raw.includes('Safari/')
          ? 'Safari'
          : 'Browser';
  const os = raw.includes('Windows')
    ? 'Windows'
    : raw.includes('Mac OS')
      ? 'macOS'
      : raw.includes('Linux')
        ? 'Linux'
        : raw.includes('Android')
          ? 'Android'
          : raw.includes('iPhone') || raw.includes('iPad')
            ? 'iOS'
            : 'Unknown OS';
  return `${browser} on ${os}`;
}

export function computeDeviceFingerprint(req) {
  const ua = req?.get?.('user-agent') || req?.headers?.['user-agent'] || '';
  const summary = summarizeUserAgent(ua);
  const ip = req?.ip || req?.socket?.remoteAddress || 'unknown';
  const fingerprintHash = crypto
    .createHash('sha256')
    .update(`${summary}|${ip}`)
    .digest('hex');
  return { fingerprintHash, summary, ip };
}

/**
 * Record initial device on registration without sending an alert.
 */
export function buildInitialDeviceEntry(req) {
  const { fingerprintHash, summary } = computeDeviceFingerprint(req);
  return {
    fingerprintHash,
    userAgentSummary: summary,
    lastSeenAt: new Date(),
  };
}

/**
 * Check if login originates from an unrecognized device/browser/IP.
 * If new, email an alert with a single-use "This wasn't me" emergency lock link.
 */
export async function checkAndAlertNewDeviceLogin({ user, plainEmail, req }) {
  const { fingerprintHash, summary, ip } = computeDeviceFingerprint(req);
  const existing = (user.knownDevices || []).find((d) => d.fingerprintHash === fingerprintHash);

  if (existing) {
    existing.lastSeenAt = new Date();
    await user.save();
    return { isNewDevice: false };
  }

  user.knownDevices = [
    ...(user.knownDevices || []).slice(-14),
    {
      fingerprintHash,
      userAgentSummary: summary,
      lastSeenAt: new Date(),
    },
  ];

  const { raw: alertToken, hash: alertHash } = generateOpaqueToken(32);
  user.panicAlertTokenHash = alertHash;
  user.panicAlertExpiresAt = new Date(Date.now() + 24 * 60 * 60 * 1000);
  await user.save();

  const panicUrl = `${env.clientOrigin}/panic?token=${alertToken}`;
  try {
    await sendTransactionalEmail({
      to: plainEmail,
      subject: 'JobPilot security alert: New login detected',
      text: `A login to your JobPilot account occurred from ${summary} (IP: ${ip}) at ${new Date().toISOString()}.\n\nIf this wasn't you, lock your account and revoke every session immediately:\n${panicUrl}\n\nEmergency token: ${alertToken}`,
      meta: { kind: 'new_device_login_alert', panicToken: alertToken, summary },
    });
  } catch {
    // Non-blocking: login should still succeed if SMTP delivery fails or is unconfigured
  }

  await recordAuditLog({
    userId: user._id,
    action: 'NEW_DEVICE_LOGIN_ALERT',
    req,
    metadata: { summary },
  });

  return { isNewDevice: true, summary };
}

/**
 * Panic lockdown:
 * Locks account, revokes every session, refresh token, extension token, API key token,
 * disconnects OAuth (Gmail/Calendar) and Telegram, and clears WebAuthn challenges.
 * Requires password reset (+ 2FA if enabled) to regain access.
 */
export async function triggerPanicLockdown({ userId, reason = 'user_panic', req = null }) {
  const user = await User.findById(userId).select('+dataKeyCiphertext');
  if (!user) return null;

  const now = new Date();
  user.panicLocked = true;
  user.panicLockedAt = now;
  user.lockUntil = new Date(now.getTime() + 365 * 24 * 60 * 60 * 1000);
  user.panicAlertTokenHash = null;
  user.panicAlertExpiresAt = null;
  user.telegramChatId = null;
  user.telegramLinkedAt = null;
  await user.save();

  const [sessionsRes, extRes, oauthRes, apiKeyRes] = await Promise.all([
    Session.updateMany(
      { userId: user._id, revokedAt: null },
      { $set: { revokedAt: now, revokedReason: reason } }
    ),
    ExtensionToken.updateMany(
      { userId: user._id, revokedAt: null },
      { $set: { revokedAt: now } }
    ),
    OAuthToken.deleteMany({ userId: user._id }),
    ApiKeySecret.updateMany(
      { userId: user._id, revokedAt: null },
      { $set: { revokedAt: now } }
    ),
    WebAuthnChallenge.deleteMany({ userId: user._id }),
  ]);

  await recordAuditLog({
    userId: user._id,
    action: 'PANIC_ACTIVATED',
    req,
    metadata: {
      reason,
      revokedSessions: sessionsRes.modifiedCount || 0,
      revokedExtensionTokens: extRes.modifiedCount || 0,
      disconnectedOAuth: oauthRes.deletedCount || 0,
      revokedApiKeys: apiKeyRes.modifiedCount || 0,
    },
  });

  try {
    const dek = decryptDataKey(user.dataKeyCiphertext);
    const plainEmail = decryptField(user.emailEncrypted, dek);
    await sendTransactionalEmail({
      to: plainEmail,
      subject: 'JobPilot EMERGENCY LOCKDOWN activated',
      text: `Your JobPilot account was locked at ${now.toISOString()} (${reason}). All sessions, refresh tokens, extension tokens, API keys, Gmail/Calendar connections, and Telegram links were revoked. To regain access, complete a password reset${user.twoFactorEnabled ? ' with your 2FA code' : ''}.`,
      meta: { kind: 'panic_lockdown' },
    });
  } catch {
    // Do not fail panic lockdown if email delivery throws
  }

  return {
    locked: true,
    revokedSessions: sessionsRes.modifiedCount || 0,
    revokedExtensionTokens: extRes.modifiedCount || 0,
    disconnectedOAuth: oauthRes.deletedCount || 0,
    revokedApiKeys: apiKeyRes.modifiedCount || 0,
  };
}
