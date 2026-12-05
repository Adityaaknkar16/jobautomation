import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import express from 'express';
import cookieParser from 'cookie-parser';
import mongoose from 'mongoose';
import { createPasskeysRouter } from '../src/routes/v1/passkeys.routes.js';
import { errorHandler } from '../src/middleware/errorHandler.js';
import { signAccessToken } from '../src/middleware/auth.js';
import { encryptDataKey, encryptField, generateDataKey } from '../src/utils/encryption.js';
import { env } from '../src/config/env.js';
import { User } from '../src/models/User.js';
import { Session } from '../src/models/Session.js';
import { Passkey } from '../src/models/Passkey.js';
import { WebAuthnChallenge } from '../src/models/WebAuthnChallenge.js';
import { ExtensionToken } from '../src/models/ExtensionToken.js';
import { OAuthToken } from '../src/models/OAuthToken.js';
import { ApiKeySecret } from '../src/models/ApiKeySecret.js';
import { AuditLog } from '../src/models/AuditLog.js';
import {
  buildInitialDeviceEntry,
  checkAndAlertNewDeviceLogin,
  triggerPanicLockdown,
} from '../src/services/panicService.js';
import { clearDevOutbox, getDevOutboxEntries } from '../src/services/mailer.js';

function chain(result) {
  const obj = {
    select: () => obj,
    sort: () => obj,
    limit: () => obj,
    lean: async () => result,
    then: (resolve, reject) => Promise.resolve(result).then(resolve, reject),
  };
  return obj;
}

describe('passkeys, new-device login alerts, and panic lockdown', () => {
  let server;
  let baseUrl;

  const userAId = new mongoose.Types.ObjectId();
  const userBId = new mongoose.Types.ObjectId();
  const sessionRecentId = new mongoose.Types.ObjectId();
  const sessionStaleId = new mongoose.Types.ObjectId();

  const dekA = generateDataKey();
  const userADoc = {
    _id: userAId,
    name: 'Alice',
    emailEncrypted: encryptField('alice@example.com', dekA),
    emailVerified: true,
    twoFactorEnabled: false,
    privacyMode: true,
    panicLocked: false,
    lockUntil: null,
    knownDevices: [],
    dataKeyCiphertext: encryptDataKey(dekA),
    dataKeyVersion: env.activeMasterKeyVersion,
    save: async function save() {
      return this;
    },
  };

  const sessionsStore = [
    {
      _id: sessionRecentId,
      userId: userAId,
      revokedAt: null,
      lastAuthenticatedAt: new Date(),
      expiresAt: new Date(Date.now() + 60_000),
    },
    {
      _id: sessionStaleId,
      userId: userAId,
      revokedAt: null,
      lastAuthenticatedAt: new Date(Date.now() - 20 * 60 * 1000), // > 10m ago
      expiresAt: new Date(Date.now() + 60_000),
    },
  ];

  const passkeysStore = [
    {
      _id: new mongoose.Types.ObjectId(),
      userId: userBId,
      name: 'Bob Passkey',
      credentialId: 'bob-cred-1',
      publicKeyEncrypted: encryptField(Buffer.from('bob-key').toString('base64'), dekA),
      counter: 0,
      transports: [],
      deviceType: 'singleDevice',
      backedUp: false,
      createdAt: new Date(),
    },
  ];
  const challengesStore = [];
  const auditEvents = [];

  const mockAdapter = {
    generateRegistrationOptions: async () => ({
      challenge: 'mock-reg-challenge-123',
      rp: { name: 'JobPilot', id: 'localhost' },
    }),
    verifyRegistrationResponse: async () => ({
      verified: true,
      registrationInfo: {
        credentialID: 'alice-cred-1',
        credentialPublicKey: new Uint8Array([1, 2, 3, 4]),
        counter: 1,
        credentialDeviceType: 'multiDevice',
        credentialBackedUp: true,
      },
    }),
    generateAuthenticationOptions: async () => ({
      challenge: 'mock-auth-challenge-456',
      rpId: 'localhost',
    }),
    verifyAuthenticationResponse: async () => ({
      verified: true,
      authenticationInfo: { newCounter: 2 },
    }),
  };

  const originals = {};

  before(async () => {
    originals.UserFindById = User.findById;
    originals.SessionFindById = Session.findById;
    originals.SessionCreate = Session.create;
    originals.SessionUpdateMany = Session.updateMany;
    originals.PasskeyFind = Passkey.find;
    originals.PasskeyCreate = Passkey.create;
    originals.PasskeyFindOne = Passkey.findOne;
    originals.PasskeyFindOneAndUpdate = Passkey.findOneAndUpdate;
    originals.PasskeyFindOneAndDelete = Passkey.findOneAndDelete;
    originals.ChallengeCreate = WebAuthnChallenge.create;
    originals.ChallengeFindOneAndDelete = WebAuthnChallenge.findOneAndDelete;
    originals.ChallengeDeleteMany = WebAuthnChallenge.deleteMany;
    originals.ExtensionUpdateMany = ExtensionToken.updateMany;
    originals.OAuthDeleteMany = OAuthToken.deleteMany;
    originals.ApiKeyUpdateMany = ApiKeySecret.updateMany;
    originals.AuditCreate = AuditLog.create;

    User.findById = (id) => chain(String(id) === String(userAId) ? userADoc : null);
    Session.findById = (id) =>
      chain(sessionsStore.find((s) => String(s._id) === String(id)) || null);
    Session.create = async (doc) => ({ _id: new mongoose.Types.ObjectId(), ...doc });
    Session.updateMany = async (_q, _u) => ({ modifiedCount: 2 });

    Passkey.find = (q) => chain(passkeysStore.filter((p) => String(p.userId) === String(q.userId)));
    Passkey.create = async (doc) => {
      const created = {
        _id: new mongoose.Types.ObjectId(),
        createdAt: new Date(),
        lastUsedAt: null,
        ...doc,
        save: async function save() {
          return this;
        },
      };
      passkeysStore.push(created);
      return created;
    };
    Passkey.findOne = (q) =>
      chain(passkeysStore.find((p) => p.credentialId === q.credentialId) || null);
    Passkey.findOneAndUpdate = (q, u) => {
      const idx = passkeysStore.findIndex(
        (p) => String(p._id) === String(q._id) && String(p.userId) === String(q.userId)
      );
      if (idx === -1) return chain(null);
      Object.assign(passkeysStore[idx], u.$set);
      return chain(passkeysStore[idx]);
    };
    Passkey.findOneAndDelete = (q) => {
      const idx = passkeysStore.findIndex(
        (p) => String(p._id) === String(q._id) && String(p.userId) === String(q.userId)
      );
      if (idx === -1) return chain(null);
      return chain(passkeysStore.splice(idx, 1)[0]);
    };

    WebAuthnChallenge.create = async (doc) => {
      challengesStore.push(doc);
      return doc;
    };
    WebAuthnChallenge.findOneAndDelete = async (q) => {
      const idx = challengesStore.findIndex(
        (c) => c.challengeId === q.challengeId && c.type === q.type
      );
      if (idx === -1) return null;
      return challengesStore.splice(idx, 1)[0];
    };
    WebAuthnChallenge.deleteMany = async () => ({ deletedCount: 0 });

    ExtensionToken.updateMany = async () => ({ modifiedCount: 1 });
    OAuthToken.deleteMany = async () => ({ deletedCount: 2 });
    ApiKeySecret.updateMany = async () => ({ modifiedCount: 1 });
    AuditLog.create = async (entry) => {
      auditEvents.push(entry);
      return entry;
    };

    const app = express();
    app.use(express.json());
    app.use(cookieParser());
    app.use('/api/v1/passkeys', createPasskeysRouter(mockAdapter));
    app.use(errorHandler);

    await new Promise((resolve) => {
      server = http.createServer(app);
      server.listen(0, '127.0.0.1', () => {
        baseUrl = `http://127.0.0.1:${server.address().port}`;
        resolve();
      });
    });
  });

  after(() => {
    User.findById = originals.UserFindById;
    Session.findById = originals.SessionFindById;
    Session.create = originals.SessionCreate;
    Session.updateMany = originals.SessionUpdateMany;
    Passkey.find = originals.PasskeyFind;
    Passkey.create = originals.PasskeyCreate;
    Passkey.findOne = originals.PasskeyFindOne;
    Passkey.findOneAndUpdate = originals.PasskeyFindOneAndUpdate;
    Passkey.findOneAndDelete = originals.PasskeyFindOneAndDelete;
    WebAuthnChallenge.create = originals.ChallengeCreate;
    WebAuthnChallenge.findOneAndDelete = originals.ChallengeFindOneAndDelete;
    WebAuthnChallenge.deleteMany = originals.ChallengeDeleteMany;
    ExtensionToken.updateMany = originals.ExtensionUpdateMany;
    OAuthToken.deleteMany = originals.OAuthDeleteMany;
    ApiKeySecret.updateMany = originals.ApiKeyUpdateMany;
    AuditLog.create = originals.AuditCreate;
    server?.close();
  });

  it('requires recent re-authentication before registering or deleting passkeys', async () => {
    const staleToken = signAccessToken({ userId: userAId, sessionId: sessionStaleId });
    const res = await fetch(`${baseUrl}/api/v1/passkeys/register/options`, {
      method: 'POST',
      headers: { Cookie: `jobpilot_access=${staleToken}` },
    });
    assert.equal(res.status, 403);
    const json = await res.json();
    assert.equal(json.error.code, 'REAUTH_REQUIRED');
  });

  it('registers, lists, prevents cross-user deletion, and logs in with a passkey', async () => {
    const recentToken = signAccessToken({ userId: userAId, sessionId: sessionRecentId });

    const optRes = await fetch(`${baseUrl}/api/v1/passkeys/register/options`, {
      method: 'POST',
      headers: { Cookie: `jobpilot_access=${recentToken}` },
    });
    assert.equal(optRes.status, 200);
    const { data: optData } = await optRes.json();
    assert.equal(optData.options.challenge, 'mock-reg-challenge-123');

    const verifyRes = await fetch(`${baseUrl}/api/v1/passkeys/register/verify`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Cookie: `jobpilot_access=${recentToken}`,
      },
      body: JSON.stringify({
        challengeId: optData.challengeId,
        name: 'Work Laptop',
        credential: { id: 'alice-cred-1', response: { transports: ['internal'] } },
      }),
    });
    assert.equal(verifyRes.status, 201);

    // Cross-user delete of Bob's passkey must 404
    const bobKeyId = passkeysStore[0]._id;
    const crossDel = await fetch(`${baseUrl}/api/v1/passkeys/${bobKeyId}`, {
      method: 'DELETE',
      headers: { Cookie: `jobpilot_access=${recentToken}` },
    });
    assert.equal(crossDel.status, 404);

    // Passkey login flow
    const loginOptRes = await fetch(`${baseUrl}/api/v1/passkeys/login/options`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({}),
    });
    assert.equal(loginOptRes.status, 200);
    const { data: loginOpt } = await loginOptRes.json();

    const loginVerifyRes = await fetch(`${baseUrl}/api/v1/passkeys/login/verify`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        challengeId: loginOpt.challengeId,
        credential: { id: 'alice-cred-1' },
      }),
    });
    assert.equal(loginVerifyRes.status, 200);
    const loginJson = await loginVerifyRes.json();
    assert.equal(loginJson.data.user.email, 'alice@example.com');
  });

  it('sends new-device login alerts with a panic token only for unrecognized devices', async () => {
    clearDevOutbox();
    const knownReq = {
      ip: '1.2.3.4',
      get: () => 'Mozilla/5.0 (Windows NT 10.0) Chrome/130.0.0.0',
    };
    const unknownReq = {
      ip: '9.8.7.6',
      get: () => 'Mozilla/5.0 (Macintosh; Intel Mac OS X) Firefox/131.0',
    };

    userADoc.knownDevices = [buildInitialDeviceEntry(knownReq)];

    const first = await checkAndAlertNewDeviceLogin({
      user: userADoc,
      plainEmail: 'alice@example.com',
      req: knownReq,
    });
    assert.equal(first.isNewDevice, false);
    assert.equal(getDevOutboxEntries().length, 0);

    const second = await checkAndAlertNewDeviceLogin({
      user: userADoc,
      plainEmail: 'alice@example.com',
      req: unknownReq,
    });
    assert.equal(second.isNewDevice, true);
    assert.ok(userADoc.panicAlertTokenHash);
    const outbox = getDevOutboxEntries();
    assert.equal(outbox.length, 1);
    assert.match(outbox[0].text, /\/panic\?token=/);
  });

  it('panic lockdown revokes all tokens/sessions and blocks subsequent passkey login', async () => {
    userADoc.telegramChatId = 'tg-999';
    const result = await triggerPanicLockdown({
      userId: userAId,
      reason: 'test_panic',
    });

    assert.equal(result.locked, true);
    assert.equal(result.revokedSessions, 2);
    assert.equal(result.revokedExtensionTokens, 1);
    assert.equal(result.disconnectedOAuth, 2);
    assert.equal(result.revokedApiKeys, 1);
    assert.equal(userADoc.panicLocked, true);
    assert.equal(userADoc.telegramChatId, null);
    assert.ok(auditEvents.some((e) => e.action === 'PANIC_ACTIVATED'));

    // Passkey login must now fail with 423 ACCOUNT_LOCKED
    const loginOptRes = await fetch(`${baseUrl}/api/v1/passkeys/login/options`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({}),
    });
    const { data: loginOpt } = await loginOptRes.json();

    const blockedRes = await fetch(`${baseUrl}/api/v1/passkeys/login/verify`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        challengeId: loginOpt.challengeId,
        credential: { id: 'alice-cred-1' },
      }),
    });
    assert.equal(blockedRes.status, 423);
  });
});
