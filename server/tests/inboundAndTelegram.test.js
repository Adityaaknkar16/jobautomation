import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import http from 'node:http';
import mongoose from 'mongoose';
import { createApp } from '../src/app.js';
import { env } from '../src/config/env.js';
import { User } from '../src/models/User.js';
import { ForwardingInboxConfig } from '../src/models/ForwardingInboxConfig.js';
import { InboundEmailEvent } from '../src/models/InboundEmailEvent.js';
import { TelegramLinkToken } from '../src/models/TelegramLinkToken.js';
import { Job } from '../src/models/Job.js';
import { Application } from '../src/models/Application.js';
import { JobSnapshot } from '../src/models/JobSnapshot.js';
import { AuditLog } from '../src/models/AuditLog.js';
import { encryptDataKey, generateDataKey, hashOpaqueToken } from '../src/utils/encryption.js';
import {
  classifyJobStatusFromEmail,
  processInboundEmailPayload,
  stripEmailHtmlAndTrackers,
  verifyInboundWebhookSignature,
} from '../src/services/forwardingInbox.js';
import {
  parseTelegramJobMessage,
  processTelegramUpdate,
  verifyTelegramWebhookSecret,
} from '../src/services/telegramService.js';

function signWebhook(rawBody, timestamp, secret) {
  return crypto.createHmac('sha256', secret).update(`${timestamp}.${rawBody}`).digest('hex');
}

describe('Phase 3 inbound email forwarding & Telegram capture security', () => {
  it('verifies HMAC webhook signatures and rejects tampered payloads or >5m replays', () => {
    const secret = 'test-webhook-signing-key-unit-only';
    const rawBody = JSON.stringify({ to: 'jp_abc@inbox.local', from: 'me@example.com' });
    const nowMs = 1_760_000_000_000;
    const freshTs = String(Math.floor(nowMs / 1000));
    const sig = signWebhook(rawBody, freshTs, secret);

    assert.equal(
      verifyInboundWebhookSignature({ rawBody, timestamp: freshTs, signature: `sha256=${sig}`, secret, nowMs }),
      true
    );
    assert.equal(
      verifyInboundWebhookSignature({
        rawBody: `${rawBody} `,
        timestamp: freshTs,
        signature: sig,
        secret,
        nowMs,
      }),
      false
    );

    const staleTs = String(Math.floor((nowMs - 6 * 60 * 1000) / 1000));
    const staleSig = signWebhook(rawBody, staleTs, secret);
    assert.equal(
      verifyInboundWebhookSignature({
        rawBody,
        timestamp: staleTs,
        signature: staleSig,
        secret,
        nowMs,
      }),
      false
    );
  });

  it('strips HTML tags, scripts, styles, and tracking pixels from forwarded emails', () => {
    const cleaned = stripEmailHtmlAndTrackers(
      '<html><head><style>body{color:red}</style></head><body><script>evil()</script><p>We would like to <b>schedule a call</b> for your interview.</p><img src="https://tracker.example/open.gif?id=1" width="1" height="1" /></body></html>'
    );
    assert.doesNotMatch(cleaned, /<script|<img|<style|evil\(\)|tracker\.example/i);
    assert.match(cleaned, /schedule a call for your interview/i);
  });

  it('classifies email intent without mutating jobs automatically', () => {
    assert.equal(
      classifyJobStatusFromEmail({ subject: 'Invitation to technical screen interview' }).suggestedStatus,
      'Interview'
    );
    assert.equal(
      classifyJobStatusFromEmail({ body: 'Unfortunately we will not be moving forward.' }).suggestedStatus,
      'Rejected'
    );
    assert.equal(
      classifyJobStatusFromEmail({ subject: 'Thank you for applying to Acme' }).suggestedStatus,
      'Applied'
    );
    assert.equal(
      classifyJobStatusFromEmail({ body: 'We are pleased to offer you the position!' }).suggestedStatus,
      'Offer'
    );
  });

  describe('Allow-list enforcement, Telegram linking, and HTTP webhooks', () => {
    let server;
    let baseUrl;
    const userId = new mongoose.Types.ObjectId();
    const jobId = new mongoose.Types.ObjectId();
    const dek = generateDataKey();
    const inboxTokenRaw = 'token1234567890abcdef';
    const inboxTokenHash = hashOpaqueToken(inboxTokenRaw);
    const createdEvents = [];
    const createdJobs = [];
    let linkedChatId = null;

    const originals = {
      ConfigFindOne: ForwardingInboxConfig.findOne,
      EventFindOne: InboundEmailEvent.findOne,
      EventCreate: InboundEmailEvent.create,
      UserFindById: User.findById,
      UserFindByIdAndUpdate: User.findByIdAndUpdate,
      UserFindOne: User.findOne,
      JobFind: Job.find,
      JobCreate: Job.create,
      AppCreate: Application.create,
      SnapCreate: JobSnapshot.create,
      TokenFindOneAndDelete: TelegramLinkToken.findOneAndDelete,
      AuditCreate: AuditLog.create,
    };

    before(async () => {
      ForwardingInboxConfig.findOne = (q) => ({
        lean: async () =>
          q.addressTokenHash === inboxTokenHash
            ? {
                _id: new mongoose.Types.ObjectId(),
                userId,
                addressTokenHash: inboxTokenHash,
                allowedSenders: ['alice.sender@example.com'],
                enabled: true,
              }
            : null,
      });

      InboundEmailEvent.findOne = (q) => ({
        lean: async () => createdEvents.find((e) => e.messageId === q.messageId) || null,
      });

      InboundEmailEvent.create = async (doc) => {
        const rec = { _id: new mongoose.Types.ObjectId(), ...doc };
        createdEvents.push(rec);
        return rec;
      };

      const userRecord = {
        _id: userId,
        panicLocked: false,
        dataKeyCiphertext: encryptDataKey(dek),
      };

      User.findById = () => ({
        select: () => ({
          lean: async () => userRecord,
        }),
      });
      User.findByIdAndUpdate = async (_id, update) => {
        if (update?.$set?.telegramChatId) {
          linkedChatId = update.$set.telegramChatId;
        }
        return userRecord;
      };
      User.findOne = (q) => ({
        select: () => ({
          lean: async () =>
            linkedChatId && q.telegramChatId === linkedChatId ? userRecord : null,
        }),
      });

      Job.find = () => ({
        lean: async () => [{ _id: jobId, userId, company: 'Acme Corp', title: 'Backend Engineer', status: 'Applied' }],
      });
      Job.create = async (doc) => {
        const rec = { _id: new mongoose.Types.ObjectId(), ...doc };
        createdJobs.push(rec);
        return { ...rec, toObject: () => rec };
      };
      Application.create = async (doc) => doc;
      JobSnapshot.create = async (doc) => ({ ...doc, _id: new mongoose.Types.ObjectId(), toObject: () => doc });
      AuditLog.create = async (doc) => doc;

      TelegramLinkToken.findOneAndDelete = async (q) => {
        if (q.codeHash === hashOpaqueToken('LINKME99')) {
          return { _id: new mongoose.Types.ObjectId(), userId };
        }
        return null;
      };

      const app = createApp();
      await new Promise((resolve) => {
        server = http.createServer(app);
        server.listen(0, '127.0.0.1', () => {
          baseUrl = `http://127.0.0.1:${server.address().port}`;
          resolve();
        });
      });
    });

    after(() => {
      ForwardingInboxConfig.findOne = originals.ConfigFindOne;
      InboundEmailEvent.findOne = originals.EventFindOne;
      InboundEmailEvent.create = originals.EventCreate;
      User.findById = originals.UserFindById;
      User.findByIdAndUpdate = originals.UserFindByIdAndUpdate;
      User.findOne = originals.UserFindOne;
      Job.find = originals.JobFind;
      Job.create = originals.JobCreate;
      Application.create = originals.AppCreate;
      JobSnapshot.create = originals.SnapCreate;
      TelegramLinkToken.findOneAndDelete = originals.TokenFindOneAndDelete;
      AuditLog.create = originals.AuditCreate;
      server?.close();
    });

    it('rejects unapproved email senders and stores pending sanitized events for allow-listed senders', async () => {
      await assert.rejects(
        () =>
          processInboundEmailPayload({
            recipientAddress: `jp_${inboxTokenRaw}@${env.inboundEmailDomain}`,
            fromAddress: 'attacker@evil.example.com',
            subject: 'Interview invite',
            textBody: 'Click here',
            messageId: 'msg-blocked-1',
          }),
        (err) => err.statusCode === 403 && err.code === 'SENDER_NOT_ALLOWED'
      );

      const accepted = await processInboundEmailPayload({
        recipientAddress: `jp_${inboxTokenRaw}@${env.inboundEmailDomain}`,
        fromAddress: 'alice.sender@example.com',
        subject: 'Acme Corp Interview Schedule',
        htmlBody: '<p>Let us schedule a technical screen.</p><img src="https://track.example/p.gif" />',
        messageId: 'msg-ok-1',
      });
      assert.equal(accepted.duplicate, false);
      assert.equal(accepted.suggestedStatus, 'Interview');
      assert.equal(accepted.matchedCompany, 'Acme Corp');
      assert.equal(createdEvents[0].reviewState, 'pending');

      const dup = await processInboundEmailPayload({
        recipientAddress: `jp_${inboxTokenRaw}@${env.inboundEmailDomain}`,
        fromAddress: 'alice.sender@example.com',
        subject: 'Acme Corp Interview Schedule',
        textBody: 'retry',
        messageId: 'msg-ok-1',
      });
      assert.equal(dup.duplicate, true);
    });

    it('enforces HMAC webhook signature and allow-list on HTTP /inbound-email/webhook', async () => {
      const payloadStr = JSON.stringify({
        messageId: 'http-msg-1',
        to: `jp_${inboxTokenRaw}@${env.inboundEmailDomain}`,
        from: 'stranger@example.com',
        subject: 'Update',
        text: 'Hello',
      });

      const unsignedRes = await fetch(`${baseUrl}/api/v1/inbound-email/webhook`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: payloadStr,
      });
      assert.equal(unsignedRes.status, 401);

      const ts = String(Date.now());
      const sig = signWebhook(payloadStr, ts, env.inboundWebhookSecret);
      const unallowedRes = await fetch(`${baseUrl}/api/v1/inbound-email/webhook`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-jobpilot-timestamp': ts,
          'x-jobpilot-signature': sig,
        },
        body: payloadStr,
      });
      assert.equal(unallowedRes.status, 403);
    });

    it('ignores unlinked Telegram chat IDs, enforces secret header, and captures jobs after /link', async () => {
      assert.equal(verifyTelegramWebhookSecret('wrong', env.telegramWebhookSecret), false);
      assert.equal(
        verifyTelegramWebhookSecret(env.telegramWebhookSecret, env.telegramWebhookSecret),
        true
      );

      const badSecretRes = await fetch(`${baseUrl}/api/v1/telegram/webhook`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-telegram-bot-api-secret-token': 'bad-secret',
        },
        body: JSON.stringify({ message: { chat: { id: 999 }, text: 'hello' } }),
      });
      assert.equal(badSecretRes.status, 401);

      const unlinkedRes = await processTelegramUpdate({
        update: { message: { chat: { id: 777777 }, text: 'Staff Engineer @ Stripe https://stripe.com/jobs/1' } },
      });
      assert.deepEqual(unlinkedRes, { ignored: true, reason: 'unlinked_chat_id' });

      const linkRes = await processTelegramUpdate({
        update: { message: { chat: { id: 888888 }, text: '/link linkme99' } },
      });
      assert.equal(linkRes.linked, true);

      const captured = await processTelegramUpdate({
        update: {
          message: {
            chat: { id: 888888 },
            text: 'Senior Backend Engineer @ Acme Corp\nhttps://boards.greenhouse.io/acme/jobs/55',
          },
        },
      });
      assert.equal(captured.saved, true);
      assert.equal(createdJobs.length, 1);
      assert.equal(createdJobs[0].company, 'Acme Corp');
      assert.equal(createdJobs[0].source, 'Telegram');

      const parsed = parseTelegramJobMessage('Vercel | Next.js Engineer https://vercel.com/careers/1');
      assert.equal(parsed.company, 'Vercel');
      assert.equal(parsed.title, 'Next.js Engineer');
      assert.equal(parsed.link, 'https://vercel.com/careers/1');
    });
  });
});
