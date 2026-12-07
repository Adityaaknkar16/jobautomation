import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import mongoose from 'mongoose';
import { createApp } from '../src/app.js';
import { env } from '../src/config/env.js';
import { User } from '../src/models/User.js';
import { Session } from '../src/models/Session.js';
import { Source } from '../src/models/Source.js';
import { DiscoveredJob } from '../src/models/DiscoveredJob.js';
import { InboundEmailEvent } from '../src/models/InboundEmailEvent.js';
import { AlertSettings } from '../src/models/AlertSettings.js';
import { Job } from '../src/models/Job.js';
import { signAccessToken } from '../src/middleware/auth.js';
import { encryptDataKey, encryptField, generateDataKey } from '../src/utils/encryption.js';
import { encryptDiscoveredJobFields, encryptInboundEmailFields } from '../src/services/fieldCrypto.js';

function chain(result) {
  const obj = {
    select: () => obj,
    populate: () => obj,
    sort: () => obj,
    limit: () => obj,
    lean: async () => result,
    then: (resolve, reject) => Promise.resolve(result).then(resolve, reject),
  };
  return obj;
}

describe('Phase 3 cross-user isolation & cron secret protection', () => {
  let server;
  let baseUrl;

  const userAId = new mongoose.Types.ObjectId();
  const userBId = new mongoose.Types.ObjectId();
  const sessionAId = new mongoose.Types.ObjectId();

  const sourceBId = new mongoose.Types.ObjectId();
  const discoveredBId = new mongoose.Types.ObjectId();
  const inboundBId = new mongoose.Types.ObjectId();
  const inboundAId = new mongoose.Types.ObjectId();
  const jobBId = new mongoose.Types.ObjectId();

  const dekA = generateDataKey();
  const dekB = generateDataKey();

  const userADoc = {
    _id: userAId,
    name: 'Alice',
    emailEncrypted: encryptField('alice@example.com', dekA),
    emailVerified: true,
    twoFactorEnabled: false,
    privacyMode: true,
    panicLocked: false,
    dataKeyCiphertext: encryptDataKey(dekA),
    dataKeyVersion: env.activeMasterKeyVersion,
  };

  const sessionADoc = {
    _id: sessionAId,
    userId: userAId,
    revokedAt: null,
    expiresAt: new Date(Date.now() + 60_000),
  };

  const sourcesB = [
    {
      _id: sourceBId,
      userId: userBId,
      name: 'Bob Private Source',
      platform: 'greenhouse',
      companyIdentifier: 'secretco',
    },
  ];

  const discoveredB = [
    {
      _id: discoveredBId,
      userId: userBId,
      platform: 'greenhouse',
      company: 'SecretCo',
      title: 'Staff Role',
      status: 'new',
      matchScore: 95,
      ...encryptDiscoveredJobFields(
        { link: 'https://boards.greenhouse.io/secretco/jobs/1', description: 'Private JD' },
        dekB
      ),
    },
  ];

  const inboundEvents = [
    {
      _id: inboundAId,
      userId: userAId,
      messageId: 'a-msg-1',
      reviewState: 'pending',
      suggestedStatus: 'Interview',
      ...encryptInboundEmailFields(
        { fromAddress: 'hr@a.example.com', subject: 'A Interview', body: 'Hello Alice' },
        dekA
      ),
    },
    {
      _id: inboundBId,
      userId: userBId,
      messageId: 'b-msg-1',
      reviewState: 'pending',
      suggestedStatus: 'Offer',
      ...encryptInboundEmailFields(
        { fromAddress: 'hr@b.example.com', subject: 'Bob Offer', body: 'Secret Offer' },
        dekB
      ),
    },
  ];

  const jobsB = [
    {
      _id: jobBId,
      userId: userBId,
      company: 'BobCompany',
      title: 'Principal Engineer',
      status: 'Applied',
    },
  ];

  const originals = {};
  const accessTokenA = signAccessToken({ userId: userAId, sessionId: sessionAId });
  const csrfToken = 'phase3-csrf-token-123456';
  const cookieHeader = `jobpilot_access=${accessTokenA}; jobpilot_csrf=${csrfToken}`;

  before(async () => {
    originals.SessionFindById = Session.findById;
    originals.UserFindById = User.findById;
    originals.SourceFind = Source.find;
    originals.SourceFindOneAndUpdate = Source.findOneAndUpdate;
    originals.SourceFindOneAndDelete = Source.findOneAndDelete;
    originals.DiscoveredFind = DiscoveredJob.find;
    originals.DiscoveredFindOne = DiscoveredJob.findOne;
    originals.DiscoveredFindOneAndUpdate = DiscoveredJob.findOneAndUpdate;
    originals.DiscoveredAggregate = DiscoveredJob.aggregate;
    originals.InboundFind = InboundEmailEvent.find;
    originals.InboundFindOne = InboundEmailEvent.findOne;
    originals.InboundFindOneAndUpdate = InboundEmailEvent.findOneAndUpdate;
    originals.InboundFindOneAndDelete = InboundEmailEvent.findOneAndDelete;
    originals.JobFindOne = Job.findOne;
    originals.AlertFind = AlertSettings.find;

    Session.findById = (id) => chain(String(id) === String(sessionAId) ? sessionADoc : null);
    User.findById = (id) => chain(String(id) === String(userAId) ? userADoc : null);

    Source.find = (q) => chain(sourcesB.filter((s) => String(s.userId) === String(q.userId)));
    Source.findOneAndUpdate = (q) =>
      chain(
        sourcesB.find((s) => String(s._id) === String(q._id) && String(s.userId) === String(q.userId)) ||
          null
      );
    Source.findOneAndDelete = (q) =>
      chain(
        sourcesB.find((s) => String(s._id) === String(q._id) && String(s.userId) === String(q.userId)) ||
          null
      );

    DiscoveredJob.find = (q) =>
      chain(discoveredB.filter((d) => String(d.userId) === String(q.userId)));
    DiscoveredJob.findOne = (q) =>
      chain(
        discoveredB.find(
          (d) => String(d._id) === String(q._id) && String(d.userId) === String(q.userId)
        ) || null
      );
    DiscoveredJob.findOneAndUpdate = (q) =>
      chain(
        discoveredB.find(
          (d) => String(d._id) === String(q._id) && String(d.userId) === String(q.userId)
        ) || null
      );
    DiscoveredJob.aggregate = async (pipeline) => {
      const uid = pipeline?.[0]?.$match?.userId;
      const owned = discoveredB.filter((d) => String(d.userId) === String(uid));
      return [
        {
          byPlatform: owned.map((d) => ({ _id: d.platform, count: 1 })),
          byRegion: [],
          byWorkMode: [],
          byJobType: [],
        },
      ];
    };

    InboundEmailEvent.find = (q) =>
      chain(inboundEvents.filter((e) => String(e.userId) === String(q.userId)));
    InboundEmailEvent.findOne = (q) =>
      chain(
        inboundEvents.find(
          (e) => String(e._id) === String(q._id) && String(e.userId) === String(q.userId)
        ) || null
      );
    InboundEmailEvent.findOneAndUpdate = (q) =>
      chain(
        inboundEvents.find(
          (e) => String(e._id) === String(q._id) && String(e.userId) === String(q.userId)
        ) || null
      );
    InboundEmailEvent.findOneAndDelete = (q) =>
      chain(
        inboundEvents.find(
          (e) => String(e._id) === String(q._id) && String(e.userId) === String(q.userId)
        ) || null
      );

    Job.findOne = (q) =>
      chain(
        jobsB.find((j) => String(j._id) === String(q._id) && String(j.userId) === String(q.userId)) ||
          null
      );

    AlertSettings.find = () => chain([]);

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
    Session.findById = originals.SessionFindById;
    User.findById = originals.UserFindById;
    Source.find = originals.SourceFind;
    Source.findOneAndUpdate = originals.SourceFindOneAndUpdate;
    Source.findOneAndDelete = originals.SourceFindOneAndDelete;
    DiscoveredJob.find = originals.DiscoveredFind;
    DiscoveredJob.findOne = originals.DiscoveredFindOne;
    DiscoveredJob.findOneAndUpdate = originals.DiscoveredFindOneAndUpdate;
    DiscoveredJob.aggregate = originals.DiscoveredAggregate;
    InboundEmailEvent.find = originals.InboundFind;
    InboundEmailEvent.findOne = originals.InboundFindOne;
    InboundEmailEvent.findOneAndUpdate = originals.InboundFindOneAndUpdate;
    InboundEmailEvent.findOneAndDelete = originals.InboundFindOneAndDelete;
    Job.findOne = originals.JobFindOne;
    AlertSettings.find = originals.AlertFind;
    server?.close();
  });

  it('prevents User A from modifying, deleting, listing, or saving User B sources and discovered jobs', async () => {
    const patchSource = await fetch(`${baseUrl}/api/v1/sources/${sourceBId}`, {
      method: 'PATCH',
      headers: {
        'Content-Type': 'application/json',
        Cookie: cookieHeader,
        'X-CSRF-Token': csrfToken,
      },
      body: JSON.stringify({ name: 'Hijacked' }),
    });
    assert.equal(patchSource.status, 404);

    const delSource = await fetch(`${baseUrl}/api/v1/sources/${sourceBId}`, {
      method: 'DELETE',
      headers: { Cookie: cookieHeader, 'X-CSRF-Token': csrfToken },
    });
    assert.equal(delSource.status, 404);

    const listInbox = await fetch(`${baseUrl}/api/v1/discover/inbox`, {
      headers: { Cookie: cookieHeader },
    });
    assert.equal(listInbox.status, 200);
    const inboxBody = await listInbox.json();
    assert.equal(inboxBody.data.jobs.length, 0);

    const saveOther = await fetch(`${baseUrl}/api/v1/discover/inbox/${discoveredBId}/save`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Cookie: cookieHeader,
        'X-CSRF-Token': csrfToken,
      },
      body: '{}',
    });
    assert.equal(saveOther.status, 404);

    const dismissOther = await fetch(`${baseUrl}/api/v1/discover/inbox/${discoveredBId}/dismiss`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Cookie: cookieHeader,
        'X-CSRF-Token': csrfToken,
      },
      body: '{}',
    });
    assert.equal(dismissOther.status, 404);
  });

  it('prevents User A from accessing User B inbound emails or confirming User B jobs', async () => {
    const listInbound = await fetch(`${baseUrl}/api/v1/inbound-email`, {
      headers: { Cookie: cookieHeader },
    });
    assert.equal(listInbound.status, 200);
    const listBody = await listInbound.json();
    assert.equal(listBody.data.events.length, 1);
    assert.equal(listBody.data.events[0].subject, 'A Interview');

    const confirmOtherEvent = await fetch(`${baseUrl}/api/v1/inbound-email/${inboundBId}/confirm`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Cookie: cookieHeader,
        'X-CSRF-Token': csrfToken,
      },
      body: JSON.stringify({ jobId: String(jobBId), status: 'Offer' }),
    });
    assert.equal(confirmOtherEvent.status, 404);

    const confirmWithOtherJob = await fetch(`${baseUrl}/api/v1/inbound-email/${inboundAId}/confirm`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Cookie: cookieHeader,
        'X-CSRF-Token': csrfToken,
      },
      body: JSON.stringify({ jobId: String(jobBId), status: 'Interview' }),
    });
    assert.equal(confirmWithOtherJob.status, 404);

    const dismissOtherEvent = await fetch(`${baseUrl}/api/v1/inbound-email/${inboundBId}/dismiss`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Cookie: cookieHeader,
        'X-CSRF-Token': csrfToken,
      },
      body: '{}',
    });
    assert.equal(dismissOtherEvent.status, 404);

    const delOtherEvent = await fetch(`${baseUrl}/api/v1/inbound-email/${inboundBId}`, {
      method: 'DELETE',
      headers: { Cookie: cookieHeader, 'X-CSRF-Token': csrfToken },
    });
    assert.equal(delOtherEvent.status, 404);
  });

  it('rejects /internal/cron/* requests without exact X-Cron-Secret', async () => {
    const missingDiscover = await fetch(`${baseUrl}/api/v1/internal/cron/discover`, {
      method: 'POST',
    });
    assert.equal(missingDiscover.status, 401);

    const wrongDigest = await fetch(`${baseUrl}/api/v1/internal/cron/digest`, {
      method: 'POST',
      headers: { 'x-cron-secret': 'invalid-secret' },
    });
    assert.equal(wrongDigest.status, 401);

    const okDiscover = await fetch(`${baseUrl}/api/v1/internal/cron/discover`, {
      method: 'POST',
      headers: { 'x-cron-secret': env.cronSecret },
    });
    assert.equal(okDiscover.status, 200);

    const okDigest = await fetch(`${baseUrl}/api/v1/internal/cron/digest`, {
      method: 'POST',
      headers: { 'x-cron-secret': env.cronSecret },
    });
    assert.equal(okDigest.status, 200);
  });
});
