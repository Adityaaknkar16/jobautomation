import jwt from 'jsonwebtoken';
import { env } from '../config/env.js';
import { User } from '../models/User.js';
import { Session } from '../models/Session.js';
import { ApiError } from '../utils/apiError.js';
import { asyncHandler } from '../utils/apiResponse.js';
import { decryptDataKey, decryptField } from '../utils/encryption.js';
import { clearCsrfCookie, issueCsrfCookie } from './csrf.js';

const RECENT_REAUTH_WINDOW_MS = 10 * 60 * 1000; // 10 minutes

export function signAccessToken({ userId, sessionId }) {
  return jwt.sign({ sub: String(userId), sid: String(sessionId), typ: 'access' }, env.jwtAccessSecret, {
    expiresIn: env.accessTokenExpiresIn,
  });
}

export function signRefreshJwt({ userId, sessionId, familyId, tokenSecret }) {
  return jwt.sign(
    { sub: String(userId), sid: String(sessionId), fam: familyId, jti: tokenSecret, typ: 'refresh' },
    env.jwtRefreshSecret,
    { expiresIn: `${env.refreshTokenExpiresDays}d` }
  );
}

export function signTwoFactorChallengeToken(userId) {
  return jwt.sign({ sub: String(userId), typ: '2fa_challenge' }, env.jwtAccessSecret, {
    expiresIn: '5m',
  });
}

export function setSessionCookies(res, { accessToken, refreshToken }) {
  const sameSite = env.isProd ? 'none' : 'lax';
  const sessionMaxAgeMs = env.refreshTokenExpiresDays * 24 * 60 * 60 * 1000;
  res.cookie(env.accessCookieName, accessToken, {
    httpOnly: true,
    secure: env.isProd,
    sameSite,
    path: '/',
    // Keep the cookie as long as the refresh session so expired access JWTs return TOKEN_EXPIRED
    // and trigger transparent client refresh instead of silently disappearing after 20 minutes.
    maxAge: sessionMaxAgeMs,
  });
  res.cookie(env.refreshCookieName, refreshToken, {
    httpOnly: true,
    secure: env.isProd,
    sameSite,
    path: '/api/v1/auth',
    maxAge: sessionMaxAgeMs,
  });
  return issueCsrfCookie(res);
}

export function clearSessionCookies(res) {
  const sameSite = env.isProd ? 'none' : 'lax';
  res.clearCookie(env.accessCookieName, {
    httpOnly: true,
    secure: env.isProd,
    sameSite,
    path: '/',
  });
  res.clearCookie(env.refreshCookieName, {
    httpOnly: true,
    secure: env.isProd,
    sameSite,
    path: '/api/v1/auth',
  });
  clearCsrfCookie(res);
}

/**
 * Verify short-lived access token, check active session, reject panic-locked accounts, and unwrap DEK.
 */
export const requireAuth = asyncHandler(async (req, _res, next) => {
  const accessToken = req.cookies?.[env.accessCookieName];
  if (!accessToken) {
    throw ApiError.unauthorized('Please log in to continue.');
  }

  let payload;
  try {
    payload = jwt.verify(accessToken, env.jwtAccessSecret);
    if (payload.typ !== 'access' || !payload.sid) {
      throw new Error('Invalid token type');
    }
  } catch {
    throw ApiError.unauthorized('Your access token expired or is invalid.', 'TOKEN_EXPIRED');
  }

  const [session, user] = await Promise.all([
    Session.findById(payload.sid).lean(),
    User.findById(payload.sub).select('+dataKeyCiphertext').lean(),
  ]);

  if (!session || session.revokedAt || new Date(session.expiresAt) <= new Date()) {
    throw ApiError.unauthorized('Session is revoked or expired.', 'SESSION_INVALID');
  }
  if (!user || user.panicLocked) {
    throw ApiError.unauthorized('Account is locked or unavailable.', 'ACCOUNT_LOCKED');
  }

  const dek = decryptDataKey(user.dataKeyCiphertext);
  const email = decryptField(user.emailEncrypted, dek);

  req.userDek = dek;
  req.user = {
    id: String(user._id),
    sessionId: String(session._id),
    lastAuthenticatedAt: session.lastAuthenticatedAt || session.createdAt,
    name: user.name,
    email,
    emailVerified: Boolean(user.emailVerified),
    twoFactorEnabled: Boolean(user.twoFactorEnabled),
    privacyMode: Boolean(user.privacyMode),
    dataKeyVersion: user.dataKeyVersion,
  };
  next();
});

/**
 * Enforce recent credential/2FA/passkey verification before high-risk actions like passkey add/remove.
 */
export function requireRecentReauth(req, _res, next) {
  const lastAuth = req.user?.lastAuthenticatedAt ? new Date(req.user.lastAuthenticatedAt).getTime() : 0;
  if (!lastAuth || Date.now() - lastAuth > RECENT_REAUTH_WINDOW_MS) {
    return next(
      ApiError.forbidden(
        'Please confirm your password or 2FA code before managing passkeys.',
        'REAUTH_REQUIRED'
      )
    );
  }
  return next();
}

export function requireVerifiedEmail(req, _res, next) {
  if (env.requireEmailVerification && !req.user?.emailVerified) {
    return next(
      ApiError.forbidden(
        'Please verify your email address before using this feature.',
        'EMAIL_NOT_VERIFIED'
      )
    );
  }
  return next();
}
