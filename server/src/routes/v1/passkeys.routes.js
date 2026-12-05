import crypto from 'node:crypto';
import express from 'express';
import mongoose from 'mongoose';
import {
  generateAuthenticationOptions,
  generateRegistrationOptions,
  verifyAuthenticationResponse,
  verifyRegistrationResponse,
} from '@simplewebauthn/server';
import { z } from 'zod';
import { env } from '../../config/env.js';
import { Passkey } from '../../models/Passkey.js';
import { WebAuthnChallenge } from '../../models/WebAuthnChallenge.js';
import { User } from '../../models/User.js';
import { ApiError } from '../../utils/apiError.js';
import { asyncHandler, sendSuccess } from '../../utils/apiResponse.js';
import { validate } from '../../middleware/validate.js';
import { authLimiter } from '../../middleware/rateLimit.js';
import { requireAuth, requireRecentReauth } from '../../middleware/auth.js';
import {
  computeBlindIndex,
  decryptDataKey,
  decryptField,
  encryptField,
} from '../../utils/encryption.js';
import { createSessionAndSetCookies } from './auth.routes.js';
import { checkAndAlertNewDeviceLogin } from '../../services/panicService.js';
import { recordAuditLog } from '../../services/auditService.js';

// Injectable verifier allows deterministic test doubles in unit/route tests
export const webAuthnAdapter = {
  generateRegistrationOptions,
  verifyRegistrationResponse,
  generateAuthenticationOptions,
  verifyAuthenticationResponse,
};

export function createPasskeysRouter(adapter = webAuthnAdapter) {
  const router = express.Router();

  const registerVerifySchema = z.object({
    challengeId: z.string().min(10),
    name: z.string().trim().min(1).max(100).default('Passkey'),
    credential: z.record(z.any()),
  });

  const renameSchema = z.object({
    name: z.string().trim().min(1, 'Passkey name is required').max(100),
  });

  const loginOptionsSchema = z.object({
    email: z.union([z.literal(''), z.string().trim().email().toLowerCase()]).optional(),
  });

  const loginVerifySchema = z.object({
    challengeId: z.string().min(10),
    credential: z.record(z.any()),
  });

  const idParamSchema = z.object({
    id: z.string().refine((v) => mongoose.isValidObjectId(v), { message: 'Invalid passkey ID' }),
  });

  router.get(
    '/',
    requireAuth,
    asyncHandler(async (req, res) => {
      const passkeys = await Passkey.find({ userId: req.user.id })
        .select('name deviceType backedUp transports lastUsedAt createdAt')
        .sort({ createdAt: -1 })
        .lean();

      return sendSuccess(res, {
        passkeys: passkeys.map((p) => ({
          id: String(p._id),
          name: p.name,
          deviceType: p.deviceType,
          backedUp: p.backedUp,
          transports: p.transports,
          lastUsedAt: p.lastUsedAt,
          createdAt: p.createdAt,
        })),
      });
    })
  );

  router.post(
    '/register/options',
    requireAuth,
    requireRecentReauth,
    asyncHandler(async (req, res) => {
      const existing = await Passkey.find({ userId: req.user.id }).lean();

      const options = await adapter.generateRegistrationOptions({
        rpName: env.webAuthnRpName,
        rpID: env.webAuthnRpId,
        userID: new Uint8Array(Buffer.from(req.user.id, 'utf8')),
        userName: req.user.email,
        userDisplayName: req.user.name,
        attestationType: 'none',
        excludeCredentials: existing.map((cred) => ({
          id: cred.credentialId,
          transports: cred.transports,
        })),
        authenticatorSelection: {
          residentKey: 'preferred',
          userVerification: 'preferred',
        },
      });

      const challengeId = crypto.randomUUID();
      await WebAuthnChallenge.create({
        challengeId,
        challenge: options.challenge,
        type: 'registration',
        userId: req.user.id,
        expiresAt: new Date(Date.now() + 5 * 60 * 1000),
      });

      return sendSuccess(res, { challengeId, options });
    })
  );

  router.post(
    '/register/verify',
    requireAuth,
    requireRecentReauth,
    validate({ body: registerVerifySchema }),
    asyncHandler(async (req, res) => {
      const challengeDoc = await WebAuthnChallenge.findOneAndDelete({
        challengeId: req.body.challengeId,
        type: 'registration',
        userId: req.user.id,
        expiresAt: { $gt: new Date() },
      });

      if (!challengeDoc) {
        throw ApiError.badRequest(
          'Passkey registration challenge expired or invalid.',
          undefined,
          'CHALLENGE_INVALID'
        );
      }

      const verification = await adapter.verifyRegistrationResponse({
        response: req.body.credential,
        expectedChallenge: challengeDoc.challenge,
        expectedOrigin: env.webAuthnOrigins,
        expectedRPID: env.webAuthnRpId,
      });

      if (!verification.verified || !verification.registrationInfo) {
        throw ApiError.badRequest('Passkey verification failed.', undefined, 'PASSKEY_VERIFY_FAILED');
      }

      const {
        credentialID,
        credentialPublicKey,
        counter,
        credentialDeviceType,
        credentialBackedUp,
      } = verification.registrationInfo;

      const publicKeyBase64 = Buffer.from(credentialPublicKey).toString('base64');
      const passkey = await Passkey.create({
        userId: req.user.id,
        name: req.body.name,
        credentialId: credentialID,
        publicKeyEncrypted: encryptField(publicKeyBase64, req.userDek),
        counter: counter || 0,
        deviceType: credentialDeviceType || 'singleDevice',
        backedUp: Boolean(credentialBackedUp),
        transports: req.body.credential?.response?.transports || [],
      });

      await recordAuditLog({
        userId: req.user.id,
        action: 'PASSKEY_ADDED',
        req,
        metadata: { passkeyId: String(passkey._id), name: passkey.name },
      });

      return sendSuccess(
        res,
        {
          passkey: {
            id: String(passkey._id),
            name: passkey.name,
            deviceType: passkey.deviceType,
            backedUp: passkey.backedUp,
            lastUsedAt: passkey.lastUsedAt,
            createdAt: passkey.createdAt,
          },
        },
        201
      );
    })
  );

  router.patch(
    '/:id',
    requireAuth,
    validate({ params: idParamSchema, body: renameSchema }),
    asyncHandler(async (req, res) => {
      const updated = await Passkey.findOneAndUpdate(
        { _id: req.params.id, userId: req.user.id },
        { $set: { name: req.body.name } },
        { new: true }
      ).lean();

      if (!updated) {
        throw ApiError.notFound('Passkey not found.');
      }

      return sendSuccess(res, {
        passkey: {
          id: String(updated._id),
          name: updated.name,
          deviceType: updated.deviceType,
          backedUp: updated.backedUp,
          lastUsedAt: updated.lastUsedAt,
          createdAt: updated.createdAt,
        },
      });
    })
  );

  router.delete(
    '/:id',
    requireAuth,
    requireRecentReauth,
    validate({ params: idParamSchema }),
    asyncHandler(async (req, res) => {
      const deleted = await Passkey.findOneAndDelete({
        _id: req.params.id,
        userId: req.user.id,
      }).lean();

      if (!deleted) {
        throw ApiError.notFound('Passkey not found.');
      }

      await recordAuditLog({
        userId: req.user.id,
        action: 'PASSKEY_REMOVED',
        req,
        metadata: { passkeyId: req.params.id },
      });

      return sendSuccess(res, { deletedId: req.params.id });
    })
  );

  router.post(
    '/login/options',
    authLimiter,
    validate({ body: loginOptionsSchema }),
    asyncHandler(async (req, res) => {
      let allowCredentials = undefined;
      let userId = null;

      if (req.body.email) {
        const emailHash = computeBlindIndex(req.body.email);
        const user = await User.findOne({ emailHash }).lean();
        if (user) {
          userId = user._id;
          const keys = await Passkey.find({ userId: user._id }).lean();
          allowCredentials = keys.map((k) => ({
            id: k.credentialId,
            transports: k.transports,
          }));
        } else {
          allowCredentials = [];
        }
      }

      const options = await adapter.generateAuthenticationOptions({
        rpID: env.webAuthnRpId,
        allowCredentials,
        userVerification: 'preferred',
      });

      const challengeId = crypto.randomUUID();
      await WebAuthnChallenge.create({
        challengeId,
        challenge: options.challenge,
        type: 'authentication',
        userId,
        expiresAt: new Date(Date.now() + 5 * 60 * 1000),
      });

      return sendSuccess(res, { challengeId, options });
    })
  );

  router.post(
    '/login/verify',
    authLimiter,
    validate({ body: loginVerifySchema }),
    asyncHandler(async (req, res) => {
      const challengeDoc = await WebAuthnChallenge.findOneAndDelete({
        challengeId: req.body.challengeId,
        type: 'authentication',
        expiresAt: { $gt: new Date() },
      });

      if (!challengeDoc) {
        throw ApiError.unauthorized('Passkey login challenge expired or invalid.', 'CHALLENGE_INVALID');
      }

      const credentialId = req.body.credential?.id;
      if (!credentialId) {
        throw ApiError.badRequest('Missing credential identifier.');
      }

      const passkey = await Passkey.findOne({ credentialId });
      if (!passkey) {
        throw ApiError.unauthorized('Passkey not recognized.', 'PASSKEY_NOT_FOUND');
      }

      if (challengeDoc.userId && String(challengeDoc.userId) !== String(passkey.userId)) {
        throw ApiError.unauthorized('Passkey does not match challenged account.');
      }

      const user = await User.findById(passkey.userId).select('+dataKeyCiphertext');
      if (!user) {
        throw ApiError.unauthorized('Account not found.');
      }

      if (user.panicLocked || (user.lockUntil && user.lockUntil > new Date())) {
        throw new ApiError(
          423,
          'ACCOUNT_LOCKED',
          'Account is locked. Complete a password reset with 2FA to regain access.'
        );
      }

      const dek = decryptDataKey(user.dataKeyCiphertext);
      const publicKeyBase64 = decryptField(passkey.publicKeyEncrypted, dek);

      const verification = await adapter.verifyAuthenticationResponse({
        response: req.body.credential,
        expectedChallenge: challengeDoc.challenge,
        expectedOrigin: env.webAuthnOrigins,
        expectedRPID: env.webAuthnRpId,
        authenticator: {
          credentialID: passkey.credentialId,
          credentialPublicKey: new Uint8Array(Buffer.from(publicKeyBase64, 'base64')),
          counter: passkey.counter,
          transports: passkey.transports,
        },
      });

      if (!verification.verified) {
        await recordAuditLog({ userId: user._id, action: 'LOGIN_PASSKEY_FAILED', req });
        throw ApiError.unauthorized('Passkey authentication failed.', 'PASSKEY_AUTH_FAILED');
      }

      passkey.counter = verification.authenticationInfo.newCounter;
      passkey.lastUsedAt = new Date();
      await passkey.save();

      const plainEmail = decryptField(user.emailEncrypted, dek);
      const { csrfToken } = await createSessionAndSetCookies(req, res, user);
      await checkAndAlertNewDeviceLogin({ user, plainEmail, req });

      await recordAuditLog({
        userId: user._id,
        action: 'LOGIN_PASSKEY_SUCCESS',
        req,
        metadata: { passkeyId: String(passkey._id) },
      });

      return sendSuccess(res, {
        user: {
          id: String(user._id),
          name: user.name,
          email: plainEmail,
          emailVerified: Boolean(user.emailVerified),
          twoFactorEnabled: Boolean(user.twoFactorEnabled),
          privacyMode: Boolean(user.privacyMode),
          dataKeyVersion: user.dataKeyVersion,
          createdAt: user.createdAt,
        },
        csrfToken,
      });
    })
  );

  return router;
}

export default createPasskeysRouter();
