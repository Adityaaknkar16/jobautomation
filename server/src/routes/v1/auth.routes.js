import crypto from 'node:crypto';
import express from 'express';
import jwt from 'jsonwebtoken';
import mongoose from 'mongoose';
import QRCode from 'qrcode';
import { z } from 'zod';
import { env } from '../../config/env.js';
import { User } from '../../models/User.js';
import { Profile } from '../../models/Profile.js';
import { Session } from '../../models/Session.js';
import { ApiError } from '../../utils/apiError.js';
import { asyncHandler, sendSuccess } from '../../utils/apiResponse.js';
import { validate } from '../../middleware/validate.js';
import { authLimiter } from '../../middleware/rateLimit.js';
import { issueCsrfCookie } from '../../middleware/csrf.js';
import {
  clearSessionCookies,
  requireAuth,
  setSessionCookies,
  signAccessToken,
  signRefreshJwt,
  signTwoFactorChallengeToken,
} from '../../middleware/auth.js';
import {
  computeBlindIndex,
  decryptDataKey,
  decryptField,
  encryptDataKey,
  encryptField,
  generateDataKey,
  generateOpaqueToken,
  hashOpaqueToken,
} from '../../utils/encryption.js';
import { validatePasswordStrength } from '../../utils/passwordPolicy.js';
import {
  buildOtpAuthUri,
  generateRecoveryCodes,
  generateTotpSecret,
  verifyTotpCode,
} from '../../utils/totp.js';
import { sendTransactionalEmail } from '../../services/mailer.js';
import { recordAuditLog } from '../../services/auditService.js';
import {
  buildInitialDeviceEntry,
  checkAndAlertNewDeviceLogin,
  triggerPanicLockdown,
} from '../../services/panicService.js';

const router = express.Router();

const registerSchema = z.object({
  name: z.string().trim().min(1, 'Name is required').max(120),
  email: z.string().trim().email('Valid email is required').toLowerCase(),
  password: z.string().min(10, 'Password must be at least 10 characters').max(128),
});

const loginSchema = z.object({
  email: z.string().trim().email('Valid email is required').toLowerCase(),
  password: z.string().min(1, 'Password is required'),
});

const verifyEmailSchema = z.object({
  token: z.string().trim().min(16),
});

const forgotPasswordSchema = z.object({
  email: z.string().trim().email().toLowerCase(),
});

const resetPasswordSchema = z.object({
  token: z.string().trim().min(16),
  password: z.string().min(10).max(128),
  code: z.string().trim().min(6).max(16).optional(),
});

const verify2faLoginSchema = z.object({
  tempToken: z.string().min(10),
  code: z.string().trim().min(6).max(16),
});

const codeBodySchema = z.object({
  code: z.string().trim().min(6).max(16),
});

const disable2faSchema = z.object({
  password: z.string().min(1),
  code: z.string().trim().min(6).max(16),
});

const reauthSchema = z.object({
  password: z.string().min(1, 'Password is required'),
  code: z.string().trim().min(6).max(16).optional(),
});

const panicFromAlertSchema = z.object({
  token: z.string().trim().min(16),
});

const sessionIdParamSchema = z.object({
  sessionId: z.string().refine((v) => mongoose.isValidObjectId(v), {
    message: 'Invalid session ID',
  }),
});

function formatAuthUser(userDoc, plainEmail) {
  return {
    id: String(userDoc._id),
    name: userDoc.name,
    email: plainEmail,
    emailVerified: Boolean(userDoc.emailVerified),
    twoFactorEnabled: Boolean(userDoc.twoFactorEnabled),
    privacyMode: Boolean(userDoc.privacyMode),
    dataKeyVersion: userDoc.dataKeyVersion,
    createdAt: userDoc.createdAt,
  };
}

export async function createSessionAndSetCookies(req, res, user) {
  const familyId = crypto.randomUUID();
  const { raw: refreshSecret, hash: refreshHash } = generateOpaqueToken(32);
  const expiresAt = new Date(Date.now() + env.refreshTokenExpiresDays * 24 * 60 * 60 * 1000);
  const now = new Date();

  const session = await Session.create({
    userId: user._id,
    familyId,
    currentTokenHash: refreshHash,
    usedTokenHashes: [],
    userAgent: String(req.get('user-agent') || '').slice(0, 240),
    ipAddress: req.ip || '',
    lastUsedAt: now,
    lastAuthenticatedAt: now,
    expiresAt,
  });

  const accessToken = signAccessToken({ userId: user._id, sessionId: session._id });
  const refreshToken = signRefreshJwt({
    userId: user._id,
    sessionId: session._id,
    familyId,
    tokenSecret: refreshSecret,
  });

  const csrfToken = setSessionCookies(res, { accessToken, refreshToken });
  return { session, csrfToken };
}

router.get('/csrf', (req, res) => {
  const existing = req.cookies?.[env.csrfCookieName];
  const csrfToken = existing || issueCsrfCookie(res);
  return sendSuccess(res, { csrfToken });
});

router.post(
  '/register',
  authLimiter,
  validate({ body: registerSchema }),
  asyncHandler(async (req, res) => {
    const { name, email, password } = req.body;

    const strength = await validatePasswordStrength(password, { email });
    if (!strength.valid) {
      throw ApiError.badRequest(strength.reason, undefined, 'WEAK_PASSWORD');
    }

    const emailHash = computeBlindIndex(email);
    const existing = await User.findOne({ emailHash }).lean();
    if (existing) {
      throw ApiError.conflict('An account with this email already exists.', 'EMAIL_EXISTS');
    }

    const dek = generateDataKey();
    const dataKeyCiphertext = encryptDataKey(dek);
    const emailEncrypted = encryptField(email, dek);
    const passwordHash = await User.hashPassword(password);
    const { raw: verifyToken, hash: verifyHash } = generateOpaqueToken(32);

    const user = await User.create({
      name,
      emailHash,
      emailEncrypted,
      passwordHash,
      emailVerified: false,
      emailVerificationTokenHash: verifyHash,
      emailVerificationExpiresAt: new Date(Date.now() + 24 * 60 * 60 * 1000),
      knownDevices: [buildInitialDeviceEntry(req)],
      dataKeyCiphertext,
      dataKeyVersion: env.activeMasterKeyVersion,
      privacyMode: true,
    });

    try {
      await Profile.create({
        userId: user._id,
        name,
        emailEncrypted: encryptField(email, dek),
      });

      await sendTransactionalEmail({
        to: email,
        subject: 'Verify your JobPilot email',
        text: `Verify your JobPilot account using this token: ${verifyToken}\nOr open: ${env.clientOrigin}/verify-email?token=${verifyToken}`,
        meta: { kind: 'email_verification', verifyToken },
      });
    } catch (err) {
      if (env.requireEmailVerification || err?.name === 'ValidationError' || err?.code === 11000) {
        await Profile.deleteOne({ userId: user._id }).catch(() => {});
        await User.deleteOne({ _id: user._id }).catch(() => {});
        throw err;
      }
    }

    const { csrfToken } = await createSessionAndSetCookies(req, res, user);
    await recordAuditLog({ userId: user._id, action: 'REGISTER', req });

    return sendSuccess(
      res,
      {
        user: formatAuthUser(user, email),
        csrfToken,
      },
      201
    );
  })
);

router.post(
  '/login',
  authLimiter,
  validate({ body: loginSchema }),
  asyncHandler(async (req, res) => {
    const { email, password } = req.body;
    const emailHash = computeBlindIndex(email);

    const user = await User.findOne({ emailHash }).select('+passwordHash +dataKeyCiphertext');
    if (!user) {
      throw ApiError.unauthorized('Invalid email or password.', 'INVALID_CREDENTIALS');
    }

    if (user.panicLocked) {
      throw new ApiError(
        423,
        'PANIC_LOCKED',
        'Account is in emergency lockdown. Complete a password reset (and 2FA if enabled) to unlock.'
      );
    }

    if (user.lockUntil && user.lockUntil > new Date()) {
      const retrySeconds = Math.ceil((user.lockUntil.getTime() - Date.now()) / 1000);
      throw new ApiError(
        423,
        'ACCOUNT_LOCKED',
        `Account temporarily locked due to repeated failed attempts. Try again in ${retrySeconds} seconds.`
      );
    }

    if (user.lockUntil && user.lockUntil <= new Date()) {
      user.failedLoginAttempts = 0;
      user.lockUntil = null;
    }

    const valid = await user.comparePassword(password);
    if (!valid) {
      user.failedLoginAttempts += 1;
      user.lastFailedLoginAt = new Date();

      if (user.failedLoginAttempts >= 5) {
        user.lockUntil = new Date(Date.now() + 15 * 60 * 1000);
        await user.save();
        await recordAuditLog({
          userId: user._id,
          action: 'ACCOUNT_LOCKED',
          req,
          metadata: { attempts: user.failedLoginAttempts },
        });
      } else {
        await user.save();
        await recordAuditLog({
          userId: user._id,
          action: 'LOGIN_FAILED',
          req,
          metadata: { attempts: user.failedLoginAttempts },
        });
      }

      if (env.nodeEnv !== 'test') {
        const delayMs = Math.min(1800, user.failedLoginAttempts * 300);
        await new Promise((resolve) => setTimeout(resolve, delayMs));
      }

      throw ApiError.unauthorized('Invalid email or password.', 'INVALID_CREDENTIALS');
    }

    user.failedLoginAttempts = 0;
    user.lockUntil = null;
    await user.save();

    if (user.twoFactorEnabled) {
      const tempToken = signTwoFactorChallengeToken(user._id);
      return sendSuccess(res, {
        requires2FA: true,
        tempToken,
      });
    }

    const dek = decryptDataKey(user.dataKeyCiphertext);
    const plainEmail = decryptField(user.emailEncrypted, dek);

    const { csrfToken } = await createSessionAndSetCookies(req, res, user);
    await checkAndAlertNewDeviceLogin({ user, plainEmail, req });
    await recordAuditLog({ userId: user._id, action: 'LOGIN_SUCCESS', req });

    return sendSuccess(res, {
      requires2FA: false,
      user: formatAuthUser(user, plainEmail),
      csrfToken,
    });
  })
);

router.post(
  '/2fa/verify-login',
  authLimiter,
  validate({ body: verify2faLoginSchema }),
  asyncHandler(async (req, res) => {
    let payload;
    try {
      payload = jwt.verify(req.body.tempToken, env.jwtAccessSecret);
      if (payload.typ !== '2fa_challenge') throw new Error('Invalid challenge token');
    } catch {
      throw ApiError.unauthorized('2FA challenge expired. Please sign in again.', '2FA_EXPIRED');
    }

    const user = await User.findById(payload.sub).select(
      '+dataKeyCiphertext +twoFactorSecretEncrypted +twoFactorRecoveryCodeHashes'
    );
    if (!user || !user.twoFactorEnabled) {
      throw ApiError.unauthorized('2FA is not active on this account.');
    }
    if (user.panicLocked) {
      throw new ApiError(423, 'PANIC_LOCKED', 'Account is locked. Complete password reset to unlock.');
    }
    if (user.lockUntil && user.lockUntil > new Date()) {
      const retrySeconds = Math.ceil((user.lockUntil.getTime() - Date.now()) / 1000);
      throw new ApiError(
        423,
        'ACCOUNT_LOCKED',
        `Account temporarily locked due to repeated failed attempts. Try again in ${retrySeconds} seconds.`
      );
    }

    const dek = decryptDataKey(user.dataKeyCiphertext);
    const secret = decryptField(user.twoFactorSecretEncrypted, dek);
    const inputCode = req.body.code.trim().toUpperCase();

    let authenticated = verifyTotpCode(secret, inputCode);
    let usedRecovery = false;

    if (!authenticated) {
      const candidateHash = hashOpaqueToken(inputCode);
      const matchIndex = (user.twoFactorRecoveryCodeHashes || []).findIndex(
        (h) => h === candidateHash
      );
      if (matchIndex !== -1) {
        authenticated = true;
        usedRecovery = true;
        user.twoFactorRecoveryCodeHashes.splice(matchIndex, 1);
        await user.save();
      }
    }

    if (!authenticated) {
      await recordAuditLog({ userId: user._id, action: 'LOGIN_2FA_FAILED', req });
      throw ApiError.unauthorized('Invalid 2FA or recovery code.', 'INVALID_2FA_CODE');
    }

    const plainEmail = decryptField(user.emailEncrypted, dek);
    const { csrfToken } = await createSessionAndSetCookies(req, res, user);
    await checkAndAlertNewDeviceLogin({ user, plainEmail, req });
    await recordAuditLog({
      userId: user._id,
      action: 'LOGIN_2FA_VERIFIED',
      req,
      metadata: { usedRecovery },
    });

    return sendSuccess(res, {
      user: formatAuthUser(user, plainEmail),
      csrfToken,
      usedRecovery,
    });
  })
);

router.post(
  '/reauthenticate',
  requireAuth,
  authLimiter,
  validate({ body: reauthSchema }),
  asyncHandler(async (req, res) => {
    const user = await User.findById(req.user.id).select(
      '+passwordHash +twoFactorSecretEncrypted'
    );
    if (!user) throw ApiError.unauthorized('Account not found.');

    const passwordOk = await user.comparePassword(req.body.password);
    if (!passwordOk) {
      throw ApiError.unauthorized('Password is incorrect.', 'INVALID_CREDENTIALS');
    }

    if (user.twoFactorEnabled) {
      if (!req.body.code) {
        throw ApiError.badRequest('2FA code is required to confirm identity.', undefined, '2FA_REQUIRED');
      }
      const secret = decryptField(user.twoFactorSecretEncrypted, req.userDek);
      if (!verifyTotpCode(secret, req.body.code)) {
        throw ApiError.unauthorized('Invalid 2FA code.', 'INVALID_2FA_CODE');
      }
    }

    await Session.findByIdAndUpdate(req.user.sessionId, {
      $set: { lastAuthenticatedAt: new Date() },
    });

    return sendSuccess(res, { reauthenticated: true });
  })
);

router.post(
  '/panic-from-alert',
  authLimiter,
  validate({ body: panicFromAlertSchema }),
  asyncHandler(async (req, res) => {
    const tokenHash = hashOpaqueToken(req.body.token);
    const user = await User.findOne({
      panicAlertTokenHash: tokenHash,
      panicAlertExpiresAt: { $gt: new Date() },
    });

    if (!user) {
      throw ApiError.badRequest(
        'Emergency alert link is invalid or expired.',
        undefined,
        'INVALID_PANIC_TOKEN'
      );
    }

    const result = await triggerPanicLockdown({
      userId: user._id,
      reason: 'unrecognized_login_alert',
      req,
    });

    clearSessionCookies(res);
    return sendSuccess(res, result);
  })
);

router.post(
  '/refresh',
  asyncHandler(async (req, res) => {
    const refreshJwt = req.cookies?.[env.refreshCookieName];
    if (!refreshJwt) {
      throw ApiError.unauthorized('Missing refresh token.', 'REFRESH_MISSING');
    }

    let payload;
    try {
      payload = jwt.verify(refreshJwt, env.jwtRefreshSecret);
      if (payload.typ !== 'refresh' || !payload.sid || !payload.jti) {
        throw new Error('Invalid refresh token payload');
      }
    } catch {
      clearSessionCookies(res);
      throw ApiError.unauthorized('Invalid refresh token.', 'REFRESH_INVALID');
    }

    const session = await Session.findById(payload.sid);
    if (!session) {
      clearSessionCookies(res);
      throw ApiError.unauthorized('Session not found.', 'SESSION_INVALID');
    }

    const presentedHash = hashOpaqueToken(payload.jti);

    if (session.usedTokenHashes.includes(presentedHash) || session.revokedAt) {
      if (!session.revokedAt) {
        session.revokedAt = new Date();
        session.revokedReason = 'refresh_token_reuse_detected';
        await session.save();
      }
      await recordAuditLog({
        userId: session.userId,
        action: 'REFRESH_REUSE_DETECTED',
        req,
        metadata: { sessionId: String(session._id) },
      });
      clearSessionCookies(res);
      throw ApiError.unauthorized(
        'Security alert: refresh token reuse detected. Session has been revoked.',
        'REFRESH_REUSE_DETECTED'
      );
    }

    if (session.currentTokenHash !== presentedHash || session.expiresAt <= new Date()) {
      clearSessionCookies(res);
      throw ApiError.unauthorized('Refresh token mismatch or expired.', 'REFRESH_EXPIRED');
    }

    const user = await User.findById(session.userId).select('+dataKeyCiphertext').lean();
    if (!user || user.panicLocked) {
      clearSessionCookies(res);
      throw ApiError.unauthorized('Account unavailable or locked.');
    }

    const { raw: nextSecret, hash: nextHash } = generateOpaqueToken(32);
    session.usedTokenHashes.push(session.currentTokenHash);
    if (session.usedTokenHashes.length > 50) {
      session.usedTokenHashes = session.usedTokenHashes.slice(-50);
    }
    session.currentTokenHash = nextHash;
    session.lastUsedAt = new Date();
    await session.save();

    const accessToken = signAccessToken({ userId: user._id, sessionId: session._id });
    const nextRefreshJwt = signRefreshJwt({
      userId: user._id,
      sessionId: session._id,
      familyId: session.familyId,
      tokenSecret: nextSecret,
    });

    const csrfToken = setSessionCookies(res, {
      accessToken,
      refreshToken: nextRefreshJwt,
    });

    return sendSuccess(res, { rotated: true, csrfToken });
  })
);

router.post(
  '/verify-email',
  authLimiter,
  validate({ body: verifyEmailSchema }),
  asyncHandler(async (req, res) => {
    const tokenHash = hashOpaqueToken(req.body.token);
    const user = await User.findOne({
      emailVerificationTokenHash: tokenHash,
      emailVerificationExpiresAt: { $gt: new Date() },
    });

    if (!user) {
      throw ApiError.badRequest(
        'Verification link is invalid or has expired.',
        undefined,
        'INVALID_VERIFICATION_TOKEN'
      );
    }

    user.emailVerified = true;
    user.emailVerificationTokenHash = null;
    user.emailVerificationExpiresAt = null;
    await user.save();

    await recordAuditLog({ userId: user._id, action: 'EMAIL_VERIFIED', req });
    return sendSuccess(res, { emailVerified: true });
  })
);

router.post(
  '/resend-verification',
  authLimiter,
  requireAuth,
  asyncHandler(async (req, res) => {
    const user = await User.findById(req.user.id);
    if (!user) throw ApiError.notFound('User not found.');
    if (user.emailVerified) {
      return sendSuccess(res, { emailVerified: true, alreadyVerified: true });
    }

    if (env.isProd && !env.smtp?.host) {
      throw new ApiError(
        503,
        'EMAIL_NOT_CONFIGURED',
        'Email delivery is not configured on this server yet.'
      );
    }

    const { raw: verifyToken, hash: verifyHash } = generateOpaqueToken(32);
    user.emailVerificationTokenHash = verifyHash;
    user.emailVerificationExpiresAt = new Date(Date.now() + 24 * 60 * 60 * 1000);
    await user.save();

    await sendTransactionalEmail({
      to: req.user.email,
      subject: 'Verify your JobPilot email',
      text: `Verify your JobPilot account using this token: ${verifyToken}\nOr open: ${env.clientOrigin}/verify-email?token=${verifyToken}`,
      meta: { kind: 'email_verification', verifyToken },
      strict: true,
    });

    return sendSuccess(res, { sent: true });
  })
);

router.post(
  '/forgot-password',
  authLimiter,
  validate({ body: forgotPasswordSchema }),
  asyncHandler(async (req, res) => {
    if (env.isProd && !env.smtp?.host) {
      throw new ApiError(
        503,
        'EMAIL_NOT_CONFIGURED',
        'Password reset email is unavailable because SMTP is not configured on this server.'
      );
    }

    const emailHash = computeBlindIndex(req.body.email);
    const user = await User.findOne({ emailHash }).select('+dataKeyCiphertext');

    if (user) {
      const { raw: resetToken, hash: resetHash } = generateOpaqueToken(32);
      user.passwordResetTokenHash = resetHash;
      user.passwordResetExpiresAt = new Date(Date.now() + 30 * 60 * 1000);
      await user.save();

      const dek = decryptDataKey(user.dataKeyCiphertext);
      const plainEmail = decryptField(user.emailEncrypted, dek);

      await sendTransactionalEmail({
        to: plainEmail,
        subject: 'JobPilot password reset',
        text: `Reset token (valid 30 minutes, single-use): ${resetToken}\nOr open: ${env.clientOrigin}/reset-password?token=${resetToken}`,
        meta: { kind: 'password_reset', resetToken },
        strict: true,
      });

      await recordAuditLog({ userId: user._id, action: 'PASSWORD_RESET_REQUESTED', req });
    }

    return sendSuccess(res, {
      message: 'If an account matches that email, a password reset link has been sent.',
    });
  })
);

router.post(
  '/reset-password',
  authLimiter,
  validate({ body: resetPasswordSchema }),
  asyncHandler(async (req, res) => {
    const tokenHash = hashOpaqueToken(req.body.token);
    const user = await User.findOne({
      passwordResetTokenHash: tokenHash,
      passwordResetExpiresAt: { $gt: new Date() },
    }).select('+dataKeyCiphertext +twoFactorSecretEncrypted +twoFactorRecoveryCodeHashes');

    if (!user) {
      throw ApiError.badRequest(
        'Password reset token is invalid or expired.',
        undefined,
        'INVALID_RESET_TOKEN'
      );
    }

    const dek = decryptDataKey(user.dataKeyCiphertext);
    const plainEmail = decryptField(user.emailEncrypted, dek);

    // Recovering from a Panic lockdown requires 2FA verification if 2FA is enabled
    if (user.panicLocked && user.twoFactorEnabled) {
      if (!req.body.code) {
        throw ApiError.badRequest(
          'Your account is in emergency lockdown; provide your 2FA or recovery code alongside the reset token.',
          undefined,
          '2FA_REQUIRED'
        );
      }
      const secret = decryptField(user.twoFactorSecretEncrypted, dek);
      const inputCode = req.body.code.trim().toUpperCase();
      let ok = verifyTotpCode(secret, inputCode);
      if (!ok) {
        const candidateHash = hashOpaqueToken(inputCode);
        const idx = (user.twoFactorRecoveryCodeHashes || []).findIndex((h) => h === candidateHash);
        if (idx !== -1) {
          ok = true;
          user.twoFactorRecoveryCodeHashes.splice(idx, 1);
        }
      }
      if (!ok) {
        throw ApiError.unauthorized('Invalid 2FA or recovery code.', 'INVALID_2FA_CODE');
      }
    }

    const strength = await validatePasswordStrength(req.body.password, { email: plainEmail });
    if (!strength.valid) {
      throw ApiError.badRequest(strength.reason, undefined, 'WEAK_PASSWORD');
    }

    user.passwordHash = await User.hashPassword(req.body.password);
    user.passwordResetTokenHash = null;
    user.passwordResetExpiresAt = null;
    user.failedLoginAttempts = 0;
    user.lockUntil = null;
    user.panicLocked = false;
    user.panicLockedAt = null;
    await user.save();

    await Session.updateMany(
      { userId: user._id, revokedAt: null },
      { $set: { revokedAt: new Date(), revokedReason: 'password_reset' } }
    );

    await recordAuditLog({ userId: user._id, action: 'PASSWORD_RESET_COMPLETED', req });
    clearSessionCookies(res);
    return sendSuccess(res, { reset: true, unlocked: true });
  })
);

router.post(
  '/logout',
  asyncHandler(async (req, res) => {
    let revoked = false;
    const refreshJwt = req.cookies?.[env.refreshCookieName];
    if (refreshJwt) {
      try {
        const payload = jwt.verify(refreshJwt, env.jwtRefreshSecret);
        if (payload?.sid) {
          await Session.findByIdAndUpdate(payload.sid, {
            $set: { revokedAt: new Date(), revokedReason: 'user_logout' },
          });
          await recordAuditLog({ userId: payload.sub, action: 'LOGOUT', req });
          revoked = true;
        }
      } catch {
        // Ignore expired/invalid refresh cookie during logout
      }
    }

    if (!revoked) {
      const accessJwt =
        req.cookies?.[env.accessCookieName] ||
        (req.headers.authorization?.startsWith('Bearer ')
          ? req.headers.authorization.slice(7).trim()
          : '');
      if (accessJwt) {
        try {
          const payload = jwt.verify(accessJwt, env.jwtAccessSecret, { ignoreExpiration: true });
          if (payload?.sid) {
            await Session.findOneAndUpdate(
              { _id: payload.sid, revokedAt: null },
              { $set: { revokedAt: new Date(), revokedReason: 'user_logout' } }
            );
            await recordAuditLog({ userId: payload.sub, action: 'LOGOUT', req });
          }
        } catch {
          // Ignore invalid access token during logout
        }
      }
    }
    clearSessionCookies(res);
    return sendSuccess(res, { loggedOut: true });
  })
);

router.post(
  '/logout-all',
  requireAuth,
  asyncHandler(async (req, res) => {
    await Session.updateMany(
      { userId: req.user.id, revokedAt: null },
      { $set: { revokedAt: new Date(), revokedReason: 'logout_everywhere' } }
    );
    await recordAuditLog({ userId: req.user.id, action: 'LOGOUT_ALL', req });
    clearSessionCookies(res);
    return sendSuccess(res, { loggedOutAll: true });
  })
);

router.get(
  '/me',
  requireAuth,
  asyncHandler(async (req, res) => {
    const user = await User.findById(req.user.id).lean();
    if (!user) throw ApiError.unauthorized('Account not found.');
    return sendSuccess(res, { user: formatAuthUser(user, req.user.email) });
  })
);

router.get(
  '/sessions',
  requireAuth,
  asyncHandler(async (req, res) => {
    const sessions = await Session.find({
      userId: req.user.id,
      revokedAt: null,
      expiresAt: { $gt: new Date() },
    })
      .sort({ lastUsedAt: -1 })
      .lean();

    const formatted = sessions.map((s) => ({
      id: String(s._id),
      userAgent: s.userAgent,
      ipAddress: s.ipAddress,
      lastUsedAt: s.lastUsedAt,
      createdAt: s.createdAt,
      expiresAt: s.expiresAt,
      isCurrent: String(s._id) === req.user.sessionId,
    }));

    return sendSuccess(res, { sessions: formatted });
  })
);

router.delete(
  '/sessions/:sessionId',
  requireAuth,
  validate({ params: sessionIdParamSchema }),
  asyncHandler(async (req, res) => {
    const session = await Session.findOneAndUpdate(
      {
        _id: req.params.sessionId,
        userId: req.user.id,
        revokedAt: null,
      },
      { $set: { revokedAt: new Date(), revokedReason: 'revoked_by_user' } },
      { new: true }
    ).lean();

    if (!session) {
      throw ApiError.notFound('Active session not found.');
    }

    await recordAuditLog({
      userId: req.user.id,
      action: 'SESSION_REVOKED',
      req,
      metadata: { targetSessionId: req.params.sessionId },
    });

    if (req.params.sessionId === req.user.sessionId) {
      clearSessionCookies(res);
    }

    return sendSuccess(res, { revokedSessionId: req.params.sessionId });
  })
);

router.post(
  '/2fa/setup',
  requireAuth,
  asyncHandler(async (req, res) => {
    const secret = generateTotpSecret();
    const otpauthUrl = buildOtpAuthUri({ secret, accountLabel: req.user.email });
    const qrDataUrl = await QRCode.toDataURL(otpauthUrl);

    await User.findByIdAndUpdate(req.user.id, {
      $set: {
        twoFactorPendingSecretEncrypted: encryptField(secret, req.userDek),
      },
    });

    return sendSuccess(res, {
      secret,
      otpauthUrl,
      qrDataUrl,
    });
  })
);

router.post(
  '/2fa/enable',
  requireAuth,
  validate({ body: codeBodySchema }),
  asyncHandler(async (req, res) => {
    const user = await User.findById(req.user.id).select('+twoFactorPendingSecretEncrypted');
    if (!user?.twoFactorPendingSecretEncrypted) {
      throw ApiError.badRequest('Start 2FA setup first before confirming.', undefined, 'NO_PENDING_2FA');
    }

    const pendingSecret = decryptField(user.twoFactorPendingSecretEncrypted, req.userDek);
    if (!verifyTotpCode(pendingSecret, req.body.code)) {
      throw ApiError.badRequest('Invalid 6-digit authenticator code.', undefined, 'INVALID_2FA_CODE');
    }

    const recoveryCodes = generateRecoveryCodes(8);
    user.twoFactorEnabled = true;
    user.twoFactorSecretEncrypted = encryptField(pendingSecret, req.userDek);
    user.twoFactorPendingSecretEncrypted = null;
    user.twoFactorRecoveryCodeHashes = recoveryCodes.map((c) => hashOpaqueToken(c));
    await user.save();

    await recordAuditLog({ userId: user._id, action: 'TWO_FACTOR_ENABLED', req });

    return sendSuccess(res, {
      twoFactorEnabled: true,
      recoveryCodes,
    });
  })
);

router.post(
  '/2fa/disable',
  requireAuth,
  validate({ body: disable2faSchema }),
  asyncHandler(async (req, res) => {
    const user = await User.findById(req.user.id).select(
      '+passwordHash +twoFactorSecretEncrypted'
    );
    if (!user || !user.twoFactorEnabled) {
      throw ApiError.badRequest('2FA is not currently enabled.');
    }

    const passwordOk = await user.comparePassword(req.body.password);
    if (!passwordOk) {
      throw ApiError.unauthorized('Current password is incorrect.');
    }

    const secret = decryptField(user.twoFactorSecretEncrypted, req.userDek);
    if (!verifyTotpCode(secret, req.body.code)) {
      throw ApiError.badRequest('Invalid 6-digit authenticator code.', undefined, 'INVALID_2FA_CODE');
    }

    user.twoFactorEnabled = false;
    user.twoFactorSecretEncrypted = null;
    user.twoFactorPendingSecretEncrypted = null;
    user.twoFactorRecoveryCodeHashes = [];
    await user.save();

    await recordAuditLog({ userId: user._id, action: 'TWO_FACTOR_DISABLED', req });
    return sendSuccess(res, { twoFactorEnabled: false });
  })
);

export default router;
