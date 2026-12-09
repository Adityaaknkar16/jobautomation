import crypto from 'node:crypto';
import { env } from '../config/env.js';
import { ApiError } from '../utils/apiError.js';

const MUTATING_METHODS = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);

export function issueCsrfCookie(res) {
  const token = crypto.randomBytes(24).toString('base64url');
  res.cookie(env.csrfCookieName, token, {
    httpOnly: false,
    secure: env.isProd,
    sameSite: env.isProd ? 'none' : 'lax',
    path: '/',
    maxAge: 7 * 24 * 60 * 60 * 1000,
  });
  return token;
}

export function clearCsrfCookie(res) {
  res.clearCookie(env.csrfCookieName, {
    httpOnly: false,
    secure: env.isProd,
    sameSite: env.isProd ? 'none' : 'lax',
    path: '/',
  });
}

/**
 * Double-submit CSRF verification for cookie-authenticated state-changing requests.
 */
export function requireCsrfForCookies(req, _res, next) {
  if (!MUTATING_METHODS.has(req.method)) {
    return next();
  }

  const authHeader = req.get('authorization') || '';
  const hasAuthCookie = Boolean(
    req.cookies?.[env.accessCookieName] || req.cookies?.[env.refreshCookieName]
  );

  if (authHeader.startsWith('Bearer ') && hasAuthCookie) {
    return next(ApiError.forbidden('Ambiguous credentials.', 'CSRF_BEARER_WITH_COOKIE'));
  }
  if (authHeader.startsWith('Bearer ')) {
    return next();
  }

  // Only enforce cookie CSRF when auth cookies are present
  if (!hasAuthCookie) {
    return next();
  }

  const cookieToken = req.cookies?.[env.csrfCookieName];
  const headerToken = req.get('x-csrf-token');

  if (!cookieToken || !headerToken) {
    return next(ApiError.forbidden('Missing CSRF token.', 'CSRF_MISSING'));
  }

  const cookieBuf = Buffer.from(String(cookieToken), 'utf8');
  const headerBuf = Buffer.from(String(headerToken), 'utf8');
  if (cookieBuf.length !== headerBuf.length || !crypto.timingSafeEqual(cookieBuf, headerBuf)) {
    return next(ApiError.forbidden('Invalid CSRF token.', 'CSRF_INVALID'));
  }

  return next();
}
