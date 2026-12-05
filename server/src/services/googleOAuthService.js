import jwt from 'jsonwebtoken';
import { env } from '../config/env.js';
import { OAuthToken } from '../models/OAuthToken.js';
import { ApiError } from '../utils/apiError.js';
import { decryptField, encryptField } from '../utils/encryption.js';
import { safeFetch } from '../utils/ssrf.js';

export const GOOGLE_OAUTH_SCOPES = {
  google_gmail: ['https://www.googleapis.com/auth/gmail.compose'],
  google_calendar: ['https://www.googleapis.com/auth/calendar.events'],
};

export function isGoogleOAuthConfigured() {
  return Boolean(env.googleClientId && env.googleClientSecret);
}

export function signOAuthStateToken({ userId, provider, nonce }) {
  return jwt.sign(
    {
      sub: String(userId),
      provider,
      nonce,
      typ: 'google_oauth_state',
    },
    env.jwtAccessSecret,
    { expiresIn: '10m' }
  );
}

export function verifyOAuthStateToken(stateToken) {
  const payload = jwt.verify(stateToken, env.jwtAccessSecret);
  if (payload?.typ !== 'google_oauth_state' || !payload?.sub || !payload?.provider || !payload?.nonce) {
    throw new Error('Invalid OAuth state payload');
  }
  return payload;
}

export function buildGoogleAuthUrl({ provider, stateToken }) {
  const scopes = GOOGLE_OAUTH_SCOPES[provider];
  if (!scopes) {
    throw ApiError.badRequest('Unsupported Google OAuth provider.');
  }
  const params = new URLSearchParams({
    client_id: env.googleClientId,
    redirect_uri: env.googleRedirectUri,
    response_type: 'code',
    scope: scopes.join(' '),
    access_type: 'offline',
    prompt: 'consent',
    include_granted_scopes: 'true',
    state: stateToken,
  });
  return `https://accounts.google.com/o/oauth2/v2/auth?${params.toString()}`;
}

export async function exchangeGoogleCodeForTokens({ code, fetchImpl = safeFetch }) {
  const body = new URLSearchParams({
    code,
    client_id: env.googleClientId,
    client_secret: env.googleClientSecret,
    redirect_uri: env.googleRedirectUri,
    grant_type: 'authorization_code',
  }).toString();

  const res = await fetchImpl('https://oauth2.googleapis.com/token', {
    method: 'POST',
    allowedHosts: ['oauth2.googleapis.com'],
    timeoutMs: 12000,
    maxBytes: 512 * 1024,
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body,
  });

  const json = JSON.parse(res.text || '{}');
  if (!res.ok || !json.access_token) {
    throw ApiError.badRequest(
      json.error_description || json.error || 'Google OAuth code exchange failed.',
      undefined,
      'GOOGLE_OAUTH_ERROR'
    );
  }

  return {
    accessToken: json.access_token,
    refreshToken: json.refresh_token || '',
    scopes: json.scope ? String(json.scope).split(/\s+/).filter(Boolean) : [],
    expiresAt: json.expires_in ? new Date(Date.now() + Number(json.expires_in) * 1000) : null,
  };
}

export async function getValidGoogleAccessToken({ userId, provider, userDek, fetchImpl = safeFetch }) {
  const tokenDoc = await OAuthToken.findOne({ userId, provider });
  if (!tokenDoc) {
    throw ApiError.badRequest(
      `Google (${provider}) is not connected yet.`,
      undefined,
      'GOOGLE_NOT_CONNECTED'
    );
  }

  const expiresSoon =
    tokenDoc.expiresAt && new Date(tokenDoc.expiresAt).getTime() <= Date.now() + 60_000;
  if (!expiresSoon) {
    return decryptField(tokenDoc.accessTokenEncrypted, userDek);
  }

  const refreshToken = tokenDoc.refreshTokenEncrypted
    ? decryptField(tokenDoc.refreshTokenEncrypted, userDek)
    : '';
  if (!refreshToken) {
    throw ApiError.unauthorized(
      'Google access token expired and no refresh token is available. Reconnect Google.',
      'GOOGLE_REAUTH_REQUIRED'
    );
  }

  const body = new URLSearchParams({
    client_id: env.googleClientId,
    client_secret: env.googleClientSecret,
    refresh_token: refreshToken,
    grant_type: 'refresh_token',
  }).toString();

  const res = await fetchImpl('https://oauth2.googleapis.com/token', {
    method: 'POST',
    allowedHosts: ['oauth2.googleapis.com'],
    timeoutMs: 12000,
    maxBytes: 512 * 1024,
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body,
  });

  const json = JSON.parse(res.text || '{}');
  if (!res.ok || !json.access_token) {
    throw ApiError.unauthorized('Could not refresh Google OAuth token. Reconnect Google.');
  }

  tokenDoc.accessTokenEncrypted = encryptField(json.access_token, userDek);
  if (json.expires_in) {
    tokenDoc.expiresAt = new Date(Date.now() + Number(json.expires_in) * 1000);
  }
  await tokenDoc.save();

  return json.access_token;
}

/**
 * Prevent RFC 2822 header injection (`CR`/`LF` sequences) in To / Subject before encoding Gmail Drafts.
 */
export function sanitizeMimeHeaderValue(val = '') {
  return String(val || '')
    .replace(/[\r\n]+/g, ' ')
    .trim()
    .slice(0, 500);
}

export function buildGmailDraftRawBase64Url({ to = '', subject = '', body = '' }) {
  const safeTo = sanitizeMimeHeaderValue(to);
  const safeSubject = sanitizeMimeHeaderValue(subject);
  const lines = [
    ...(safeTo ? [`To: ${safeTo}`] : []),
    `Subject: ${safeSubject || 'JobPilot Draft'}`,
    'MIME-Version: 1.0',
    'Content-Type: text/plain; charset="UTF-8"',
    '',
    String(body || ''),
  ];
  return Buffer.from(lines.join('\r\n'), 'utf8').toString('base64url');
}

/**
 * Create a draft in the user's Gmail account (STRICTLY creates a draft, never calls messages.send).
 */
export async function createGmailDraftViaApi({
  userId,
  userDek,
  to = '',
  subject = '',
  body = '',
  fetchImpl = safeFetch,
}) {
  const accessToken = await getValidGoogleAccessToken({
    userId,
    provider: 'google_gmail',
    userDek,
    fetchImpl,
  });

  const raw = buildGmailDraftRawBase64Url({ to, subject, body });
  const res = await fetchImpl('https://gmail.googleapis.com/gmail/v1/users/me/drafts', {
    method: 'POST',
    allowedHosts: ['gmail.googleapis.com'],
    timeoutMs: 12000,
    maxBytes: 512 * 1024,
    headers: {
      Authorization: `Bearer ${accessToken}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({ message: { raw } }),
  });

  const json = JSON.parse(res.text || '{}');
  if (!res.ok || !json.id) {
    throw ApiError.badRequest(
      json?.error?.message || 'Failed to create Gmail draft.',
      undefined,
      'GMAIL_DRAFT_FAILED'
    );
  }

  return {
    gmailDraftId: json.id,
    messageId: json.message?.id || '',
  };
}

/**
 * Create an interview event on the user's primary Google Calendar.
 */
export async function createCalendarInterviewEventViaApi({
  userId,
  userDek,
  title,
  startIso,
  endIso,
  description = '',
  location = '',
  fetchImpl = safeFetch,
}) {
  const accessToken = await getValidGoogleAccessToken({
    userId,
    provider: 'google_calendar',
    userDek,
    fetchImpl,
  });

  const res = await fetchImpl('https://www.googleapis.com/calendar/v3/calendars/primary/events', {
    method: 'POST',
    allowedHosts: ['www.googleapis.com'],
    timeoutMs: 12000,
    maxBytes: 512 * 1024,
    headers: {
      Authorization: `Bearer ${accessToken}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      summary: String(title || 'Interview').slice(0, 250),
      description: String(description || '').slice(0, 4000),
      location: String(location || '').slice(0, 300),
      start: { dateTime: new Date(startIso).toISOString() },
      end: { dateTime: new Date(endIso).toISOString() },
    }),
  });

  const json = JSON.parse(res.text || '{}');
  if (!res.ok || !json.id) {
    throw ApiError.badRequest(
      json?.error?.message || 'Failed to create Google Calendar event.',
      undefined,
      'CALENDAR_EVENT_FAILED'
    );
  }

  return {
    eventId: json.id,
    htmlLink: json.htmlLink || '',
  };
}

export async function revokeGoogleTokenUpstream({ token, fetchImpl = safeFetch }) {
  if (!token) return;
  try {
    await fetchImpl('https://oauth2.googleapis.com/revoke', {
      method: 'POST',
      allowedHosts: ['oauth2.googleapis.com'],
      timeoutMs: 5000,
      maxBytes: 128 * 1024,
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ token }).toString(),
    });
  } catch {
    // Non-fatal during disconnect
  }
}
