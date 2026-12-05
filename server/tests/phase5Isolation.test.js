import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import mongoose from 'mongoose';
import { createApp } from '../src/app.js';
import { env } from '../src/config/env.js';
import { User } from '../src/models/User.js';
import { Session } from '../src/models/Session.js';
import { Job } from '../src/models/Job.js';
import { InterviewPrep } from '../src/models/InterviewPrep.js';
import { MockInterviewSession } from '../src/models/MockInterviewSession.js';
import { InterviewDebrief } from '../src/models/InterviewDebrief.js';
import { Offer } from '../src/models/Offer.js';
import { signAccessToken } from '../src/middleware/auth.js';
import { encryptDataKey, encryptField, generateDataKey } from '../src/utils/encryption.js';
import {
  encryptDebriefFields,
  encryptInterviewPrepFields,
  encryptMockSessionFields,
  encryptOfferFields,
} from '../src/services/fieldCrypto.js';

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

describe('Phase 5 cross-user isolation (prep kits, mock interviews, debriefs, offers)', () => {
  let server;
  let baseUrl;

  const userAId = new mongoose.Types.ObjectId();
  const userBId = new mongoose.Types.ObjectId();
  const sessionAId = new mongoose.Types.ObjectId();

  const jobBId = new mongoose.Types.ObjectId();
  const prepBId = new mongoose.Types.ObjectId();
  const mockBId = new mongoose.Types.ObjectId();
  const debriefBId = new mongoose.Types.ObjectId();
  const offerBId = new mongoose.Types.ObjectId();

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

  const jobsB = [{ _id: jobBId, userId: userBId, company: 'SecretCo', title: 'Staff Eng' }];
  const prepsB = [
    {
      _id: prepBId,
      userId: userBId,
      company: 'SecretCo',
      role: 'Staff Eng',
      roundType: 'technical',
      ...encryptInterviewPrepFields({ companySnapshot: 'Bob secret prep' }, dekB),
    },
  ];
  const mocksB = [
    {
      _id: mockBId,
      userId: userBId,
      company: 'SecretCo',
      role: 'Staff Eng',
      roundType: 'technical',
      status: 'in_progress',
      ...encryptMockSessionFields({ transcript: [{ role: 'interviewer', content: 'Secret Q' }] }, dekB),
    },
  ];
  const debriefsB = [
    {
      _id: debriefBId,
      userId: userBId,
      company: 'SecretCo',
      role: 'Staff Eng',
      ...encryptDebriefFields({ questionsAsked: ['Bob secret question'], wentWell: 'Secret' }, dekB),
    },
  ];
  const offersB = [
    {
      _id: offerBId,
      userId: userBId,
      company: 'SecretCo',
      role: 'Staff Eng',
      currency: 'USD',
      ...encryptOfferFields({ baseSalary: 300_000 }, dekB),
    },
  ];

  const originals = {};
  const accessTokenA = signAccessToken({ userId: userAId, sessionId: sessionAId });
  const csrfToken = 'phase5-csrf-token-123456';
  const cookieHeader = `jobpilot_access=${accessTokenA}; jobpilot_csrf=${csrfToken}`;

  before(async () => {
    originals.SessionFindById = Session.findById;
    originals.UserFindById = User.findById;
    originals.JobFindOne = Job.findOne;
    originals.PrepFind = InterviewPrep.find;
    originals.PrepDelete = InterviewPrep.findOneAndDelete;
    originals.MockFind = MockInterviewSession.find;
    originals.MockFindOne = MockInterviewSession.findOne;
    originals.MockDelete = MockInterviewSession.findOneAndDelete;
    originals.DebriefFind = InterviewDebrief.find;
    originals.DebriefFindOne = InterviewDebrief.findOne;
    originals.DebriefUpdate = InterviewDebrief.findOneAndUpdate;
    originals.DebriefDelete = InterviewDebrief.findOneAndDelete;
    originals.OfferFind = Offer.find;
    originals.OfferFindOne = Offer.findOne;
    originals.OfferDelete = Offer.findOneAndDelete;

    Session.findById = (id) => chain(String(id) === String(sessionAId) ? sessionADoc : null);
    User.findById = (id) => chain(String(id) === String(userAId) ? userADoc : null);
    Job.findOne = (q) =>
      chain(
        jobsB.find((j) => String(j._id) === String(q._id) && String(j.userId) === String(q.userId)) ||
          null
      );

    InterviewPrep.find = (q) =>
      chain(prepsB.filter((p) => String(p.userId) === String(q.userId)));
    InterviewPrep.findOneAndDelete = (q) =>
      chain(
        prepsB.find((p) => String(p._id) === String(q._id) && String(p.userId) === String(q.userId)) ||
          null
      );

    MockInterviewSession.find = (q) =>
      chain(mocksB.filter((m) => String(m.userId) === String(q.userId)));
    MockInterviewSession.findOne = (q) =>
      chain(
        mocksB.find((m) => String(m._id) === String(q._id) && String(m.userId) === String(q.userId)) ||
          null
      );
    MockInterviewSession.findOneAndDelete = (q) =>
      chain(
        mocksB.find((m) => String(m._id) === String(q._id) && String(m.userId) === String(q.userId)) ||
          null
      );

    InterviewDebrief.find = (q) =>
      chain(debriefsB.filter((d) => String(d.userId) === String(q.userId)));
    InterviewDebrief.findOne = (q) =>
      chain(
        debriefsB.find((d) => String(d._id) === String(q._id) && String(d.userId) === String(q.userId)) ||
          null
      );
    InterviewDebrief.findOneAndUpdate = (q) =>
      chain(
        debriefsB.find((d) => String(d._id) === String(q._id) && String(d.userId) === String(q.userId)) ||
          null
      );
    InterviewDebrief.findOneAndDelete = (q) =>
      chain(
        debriefsB.find((d) => String(d._id) === String(q._id) && String(d.userId) === String(q.userId)) ||
          null
      );

    Offer.find = (q) => chain(offersB.filter((o) => String(o.userId) === String(q.userId)));
    Offer.findOne = (q) =>
      chain(
        offersB.find((o) => String(o._id) === String(q._id) && String(o.userId) === String(q.userId)) ||
          null
      );
    Offer.findOneAndDelete = (q) =>
      chain(
        offersB.find((o) => String(o._id) === String(q._id) && String(o.userId) === String(q.userId)) ||
          null
      );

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
    Job.findOne = originals.JobFindOne;
    InterviewPrep.find = originals.PrepFind;
    InterviewPrep.findOneAndDelete = originals.PrepDelete;
    MockInterviewSession.find = originals.MockFind;
    MockInterviewSession.findOne = originals.MockFindOne;
    MockInterviewSession.findOneAndDelete = originals.MockDelete;
    InterviewDebrief.find = originals.DebriefFind;
    InterviewDebrief.findOne = originals.DebriefFindOne;
    InterviewDebrief.findOneAndUpdate = originals.DebriefUpdate;
    InterviewDebrief.findOneAndDelete = originals.DebriefDelete;
    Offer.find = originals.OfferFind;
    Offer.findOne = originals.OfferFindOne;
    Offer.findOneAndDelete = originals.OfferDelete;
    server?.close();
  });

  it('prevents User A from listing or deleting User B prep kits, mock sessions, or debriefs', async () => {
    const listPreps = await fetch(`${baseUrl}/api/v1/interview-prep`, {
      headers: { Cookie: cookieHeader },
    });
    assert.equal(listPreps.status, 200);
    assert.equal((await listPreps.json()).data.preps.length, 0);

    const delPrep = await fetch(`${baseUrl}/api/v1/interview-prep/${prepBId}`, {
      method: 'DELETE',
      headers: { Cookie: cookieHeader, 'X-CSRF-Token': csrfToken },
    });
    assert.equal(delPrep.status, 404);

    const prepOnOtherJob = await fetch(`${baseUrl}/api/v1/interview-prep/generate`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Cookie: cookieHeader,
        'X-CSRF-Token': csrfToken,
      },
      body: JSON.stringify({ jobId: String(jobBId), useAi: false }),
    });
    assert.equal(prepOnOtherJob.status, 404);

    const msgMock = await fetch(`${baseUrl}/api/v1/mock-interviews/${mockBId}/message`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Cookie: cookieHeader,
        'X-CSRF-Token': csrfToken,
      },
      body: JSON.stringify({ message: 'hijack' }),
    });
    assert.equal(msgMock.status, 404);

    const delMock = await fetch(`${baseUrl}/api/v1/mock-interviews/${mockBId}`, {
      method: 'DELETE',
      headers: { Cookie: cookieHeader, 'X-CSRF-Token': csrfToken },
    });
    assert.equal(delMock.status, 404);

    const listDebriefs = await fetch(`${baseUrl}/api/v1/debriefs`, {
      headers: { Cookie: cookieHeader },
    });
    assert.equal(listDebriefs.status, 200);
    assert.equal((await listDebriefs.json()).data.debriefs.length, 0);

    const patchDebrief = await fetch(`${baseUrl}/api/v1/debriefs/${debriefBId}`, {
      method: 'PATCH',
      headers: {
        'Content-Type': 'application/json',
        Cookie: cookieHeader,
        'X-CSRF-Token': csrfToken,
      },
      body: JSON.stringify({ outcome: 'passed' }),
    });
    assert.equal(patchDebrief.status, 404);

    const followUpDebrief = await fetch(`${baseUrl}/api/v1/debriefs/${debriefBId}/follow-up`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Cookie: cookieHeader,
        'X-CSRF-Token': csrfToken,
      },
      body: '{}',
    });
    assert.equal(followUpDebrief.status, 404);

    const delDebrief = await fetch(`${baseUrl}/api/v1/debriefs/${debriefBId}`, {
      method: 'DELETE',
      headers: { Cookie: cookieHeader, 'X-CSRF-Token': csrfToken },
    });
    assert.equal(delDebrief.status, 404);
  });

  it('prevents User A from reading, modifying, negotiating, or deleting User B salary offers', async () => {
    const listOffers = await fetch(`${baseUrl}/api/v1/offers`, {
      headers: { Cookie: cookieHeader },
    });
    assert.equal(listOffers.status, 200);
    assert.equal((await listOffers.json()).data.offers.length, 0);

    const patchOffer = await fetch(`${baseUrl}/api/v1/offers/${offerBId}`, {
      method: 'PATCH',
      headers: {
        'Content-Type': 'application/json',
        Cookie: cookieHeader,
        'X-CSRF-Token': csrfToken,
      },
      body: JSON.stringify({ status: 'declined' }),
    });
    assert.equal(patchOffer.status, 404);

    const negOffer = await fetch(`${baseUrl}/api/v1/offers/${offerBId}/negotiation-script`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Cookie: cookieHeader,
        'X-CSRF-Token': csrfToken,
      },
      body: JSON.stringify({ targetAsk: '+20%' }),
    });
    assert.equal(negOffer.status, 404);

    const delOffer = await fetch(`${baseUrl}/api/v1/offers/${offerBId}`, {
      method: 'DELETE',
      headers: { Cookie: cookieHeader, 'X-CSRF-Token': csrfToken },
    });
    assert.equal(delOffer.status, 404);
  });
});
