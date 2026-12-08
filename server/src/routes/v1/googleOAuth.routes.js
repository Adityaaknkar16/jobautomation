import crypto from 'node:crypto';
import express from 'express';
import mongoose from 'mongoose';
import { z } from 'zod';
import { env } from '../../config/env.js';
import { OAuthToken } from '../../models/OAuthToken.js';
import { User } from '../../models/User.js';
import { EmailDraft } from '../../models/EmailDraft.js';
import { Job } from '../../models/Job.js';
import { requireAuth } from '../../middleware/auth.js';
import { validate } from '../../middleware/validate.js';
import { ApiError } from '../../utils/apiError.js';
import { asyncHandler, sendSuccess } from '../../utils/apiResponse.js';
import { decryptDataKey, decryptField, encryptField } from '../../utils/encryption.js';
import { decryptDraftDoc } from '../../services/fieldCrypto.js';
import {
  buildGoogleAuthUrl,
  createCalendarInterviewEventViaApi,
  createGmailDraftViaApi,
  exchangeGoogleCodeForTokens,
  GOOGLE_OAUTH_SCOPES,
  isGoogleOAuthConfigured,
  revokeGoogleTokenUpstream,
  signOAuthStateToken,
  verifyOAuthStateToken,
} from '../../services/googleOAuthService.js';
import { recordAuditLog } from '../../services/auditService.js';

const router = express.Router();

const OAUTH_STATE_COOKIE = 'jp_oauth_state';

const connectSchema = z.object({
  provider: z.enum(['google_gmail', 'google_calendar']),
});

const providerParamSchema = z.object({
  provider: z.enum(['google_gmail', 'google_calendar']),
});

const gmailDraftSchema = z.object({
  draftId: z
    .union([
      z.null(),
      z.literal(''),
      z.string().refine((v) => mongoose.isValidObjectId(v), { message: 'Invalid draftId' }),
    ])
    .optional(),
  to: z.union([z.literal(''), z.string().trim().email()]).optional().default(''),
  subject: z.string().trim().max(300).optional().default(''),
  body: z.string().max(50000).optional().default(''),
});

const calendarEventSchema = z.object({
  jobId: z
    .union([
      z.null(),
      z.literal(''),
      z.string().refine((v) => mongoose.isValidObjectId(v), { message: 'Invalid jobId' }),
    ])
    .optional(),
  title: z.string().trim().min(1, 'Event title is required').max(250),
  startIso: z.coerce.date(),
  endIso: z.coerce.date(),
  description: z.string().max(4000).optional().default(''),
  location: z.string().trim().max(300).optional().default(''),
});

/**
 * Google OAuth callback — validates signed state token + browser nonce cookie against Login-CSRF.
 */
router.get(
  '/callback',
  asyncHandler(async (req, res) => {
    const finishRedirect = (status, extra = '') =>
      res.redirect(`${env.clientOrigin}/growth?google=${encodeURIComponent(status)}${extra}`);

    const oauthCookieClearOpts = {
      httpOnly: true,
      secure: env.isProd,
      sameSite: env.isProd ? 'none' : 'lax',
      path: '/api/v1',
    };

    if (req.query.error) {
      res.clearCookie(OAUTH_STATE_COOKIE, oauthCookieClearOpts);
      return finishRedirect('error', `&reason=${encodeURIComponent(String(req.query.error))}`);
    }

    const code = String(req.query.code || '');
    const stateParam = String(req.query.state || '');
    const cookieNonce = String(req.cookies?.[OAUTH_STATE_COOKIE] || '');
    res.clearCookie(OAUTH_STATE_COOKIE, oauthCookieClearOpts);

    if (!code || !stateParam || !cookieNonce) {
      throw ApiError.forbidden('Missing or expired OAuth CSRF state cookie.', 'OAUTH_STATE_INVALID');
    }

    let decodedState;
    try {
      decodedState = verifyOAuthStateToken(stateParam);
    } catch {
      throw ApiError.forbidden('Invalid or expired Google OAuth state.', 'OAUTH_STATE_INVALID');
    }

    const a = Buffer.from(decodedState.nonce, 'utf8');
    const b = Buffer.from(cookieNonce, 'utf8');
    if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) {
      throw ApiError.forbidden('OAuth state nonce mismatch.', 'OAUTH_STATE_MISMATCH');
    }

    const user = await User.findById(decodedState.sub).select('+dataKeyCiphertext').lean();
    if (!user || user.panicLocked) {
      throw ApiError.forbidden('Account unavailable.', 'ACCOUNT_LOCKED');
    }

    const dek = decryptDataKey(user.dataKeyCiphertext);
    const exchanged = await exchangeGoogleCodeForTokens({ code });

    const grantedScopes =
      exchanged.scopes.length > 0 ? exchanged.scopes : GOOGLE_OAUTH_SCOPES[decodedState.provider];

    const updates = {
      accessTokenEncrypted: encryptField(exchanged.accessToken, dek),
      scopes: grantedScopes,
      expiresAt: exchanged.expiresAt,
    };
    if (exchanged.refreshToken) {
      updates.refreshTokenEncrypted = encryptField(exchanged.refreshToken, dek);
    }

    await OAuthToken.findOneAndUpdate(
      { userId: user._id, provider: decodedState.provider },
      { $set: updates },
      { upsert: true, new: true }
    );

    await recordAuditLog({
      userId: user._id,
      action: 'GOOGLE_OAUTH_CONNECTED',
      req,
      metadata: { provider: decodedState.provider, scopes: grantedScopes },
    });

    return finishRedirect('connected', `&provider=${encodeURIComponent(decodedState.provider)}`);
  })
);

router.use(requireAuth);

router.get(
  '/status',
  asyncHandler(async (req, res) => {
    const tokens = await OAuthToken.find({ userId: req.user.id }).lean();
    const byProvider = new Map(tokens.map((t) => [t.provider, t]));
    const formatProv = (prov) => {
      const doc = byProvider.get(prov);
      return {
        connected: Boolean(doc),
        scopes: doc?.scopes || [],
        expiresAt: doc?.expiresAt || null,
      };
    };

    return sendSuccess(res, {
      configured: isGoogleOAuthConfigured(),
      redirectUri: env.googleRedirectUri,
      providers: {
        google_gmail: formatProv('google_gmail'),
        google_calendar: formatProv('google_calendar'),
      },
    });
  })
);

router.post(
  '/connect',
  validate({ body: connectSchema }),
  asyncHandler(async (req, res) => {
    if (!isGoogleOAuthConfigured()) {
      throw ApiError.badRequest(
        'GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET are not configured in .env yet.',
        undefined,
        'OAUTH_NOT_CONFIGURED'
      );
    }

    const nonce = crypto.randomBytes(20).toString('base64url');
    const stateToken = signOAuthStateToken({
      userId: req.user.id,
      provider: req.body.provider,
      nonce,
    });

    res.cookie(OAUTH_STATE_COOKIE, nonce, {
      httpOnly: true,
      secure: env.isProd,
      sameSite: env.isProd ? 'none' : 'lax',
      path: '/api/v1',
      maxAge: 10 * 60 * 1000,
    });

    return sendSuccess(res, {
      authUrl: buildGoogleAuthUrl({ provider: req.body.provider, stateToken }),
    });
  })
);

router.delete(
  '/:provider',
  validate({ params: providerParamSchema }),
  asyncHandler(async (req, res) => {
    const deleted = await OAuthToken.findOneAndDelete({
      userId: req.user.id,
      provider: req.params.provider,
    }).lean();

    if (deleted?.accessTokenEncrypted) {
      try {
        const plainAccess = decryptField(deleted.accessTokenEncrypted, req.userDek);
        await revokeGoogleTokenUpstream({ token: plainAccess });
      } catch {
        // Non-fatal
      }
    }

    await recordAuditLog({
      userId: req.user.id,
      action: 'GOOGLE_OAUTH_DISCONNECTED',
      req,
      metadata: { provider: req.params.provider },
    });

    return sendSuccess(res, { disconnected: true, provider: req.params.provider });
  })
);

router.post(
  '/gmail/create-draft',
  validate({ body: gmailDraftSchema }),
  asyncHandler(async (req, res) => {
    let to = req.body.to;
    let subject = req.body.subject;
    let body = req.body.body;

    let draftDoc = null;
    if (req.body.draftId) {
      draftDoc = await EmailDraft.findOne({ _id: req.body.draftId, userId: req.user.id });
      if (!draftDoc) throw ApiError.notFound('Saved outreach draft not found.');
      const dec = decryptDraftDoc(draftDoc.toObject(), req.userDek);
      to = to || dec.recipientEmail;
      subject = subject || dec.subject;
      body = body || dec.body;
    }

    if (!body.trim()) {
      throw ApiError.badRequest('Email draft body is required.');
    }

    const created = await createGmailDraftViaApi({
      userId: req.user.id,
      userDek: req.userDek,
      to,
      subject,
      body,
    });

    if (draftDoc) {
      draftDoc.status = 'approved';
      await draftDoc.save();
    }

    await recordAuditLog({
      userId: req.user.id,
      action: 'GMAIL_DRAFT_CREATED',
      req,
      metadata: { gmailDraftId: created.gmailDraftId },
    });

    return sendSuccess(res, created, 201);
  })
);

router.post(
  '/calendar/interview-event',
  validate({ body: calendarEventSchema }),
  asyncHandler(async (req, res) => {
    if (new Date(req.body.endIso) <= new Date(req.body.startIso)) {
      throw ApiError.badRequest('End time must be after start time.');
    }

    if (req.body.jobId) {
      const exists = await Job.findOne({ _id: req.body.jobId, userId: req.user.id }).lean();
      if (!exists) throw ApiError.notFound('Linked job not found.');
    }

    const created = await createCalendarInterviewEventViaApi({
      userId: req.user.id,
      userDek: req.userDek,
      title: req.body.title,
      startIso: req.body.startIso,
      endIso: req.body.endIso,
      description: req.body.description,
      location: req.body.location,
    });

    await recordAuditLog({
      userId: req.user.id,
      action: 'CALENDAR_EVENT_CREATED',
      req,
      metadata: { eventId: created.eventId },
    });

    return sendSuccess(res, created, 201);
  })
);

export default router;
