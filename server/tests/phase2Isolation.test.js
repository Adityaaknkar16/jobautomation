import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import mongoose from 'mongoose';
import { createApp } from '../src/app.js';
import { User } from '../src/models/User.js';
import { Session } from '../src/models/Session.js';
import { EmailDraft } from '../src/models/EmailDraft.js';
import { CoverLetterSnippet } from '../src/models/CoverLetterSnippet.js';
import { Job } from '../src/models/Job.js';
import { Resume } from '../src/models/Resume.js';
import { AnswerHistory } from '../src/models/AnswerHistory.js';
import { signAccessToken } from '../src/middleware/auth.js';
import { encryptDataKey, encryptField, generateDataKey } from '../src/utils/encryption.js';
import { env } from '../src/config/env.js';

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

describe('Phase 2 cross-user isolation (drafts, snippets, snapshots, verdict, exports, answer history)', () => {
  let server;
  let baseUrl;

  const userAId = new mongoose.Types.ObjectId();
  const userBId = new mongoose.Types.ObjectId();
  const sessionAId = new mongoose.Types.ObjectId();

  const draftBId = new mongoose.Types.ObjectId();
  const snippetBId = new mongoose.Types.ObjectId();
  const jobBId = new mongoose.Types.ObjectId();
  const resumeBId = new mongoose.Types.ObjectId();
  const historyBId = new mongoose.Types.ObjectId();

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

  const draftsB = [
    {
      _id: draftBId,
      userId: userBId,
      kind: 'cold_email',
      bodyEncrypted: encryptField('Bob private outreach', dekB),
    },
  ];
  const snippetsB = [
    {
      _id: snippetBId,
      userId: userBId,
      title: 'Bob Snippet',
      contentEncrypted: encryptField('Bob paragraph', dekB),
    },
  ];
  const jobsB = [
    {
      _id: jobBId,
      userId: userBId,
      company: 'SecretInc',
      title: 'Staff Engineer',
    },
  ];
  const resumesB = [
    {
      _id: resumeBId,
      userId: userBId,
      title: 'Bob Resume',
      rawTextEncrypted: encryptField('Bob confidential CV', dekB),
    },
  ];
  const historyB = [
    {
      _id: historyBId,
      userId: userBId,
      questionEncrypted: encryptField('Expected salary?', dekB),
      answerEncrypted: encryptField('90 LPA', dekB),
    },
  ];

  const originals = {};
  const accessTokenA = signAccessToken({ userId: userAId, sessionId: sessionAId });
  const csrfToken = 'phase2-csrf-token-123456';
  const cookieHeader = `jobpilot_access=${accessTokenA}; jobpilot_csrf=${csrfToken}`;

  before(async () => {
    originals.SessionFindById = Session.findById;
    originals.UserFindById = User.findById;
    originals.DraftFindOne = EmailDraft.findOne;
    originals.DraftFindOneAndDelete = EmailDraft.findOneAndDelete;
    originals.SnippetFindOneAndUpdate = CoverLetterSnippet.findOneAndUpdate;
    originals.SnippetFindOneAndDelete = CoverLetterSnippet.findOneAndDelete;
    originals.JobFindOne = Job.findOne;
    originals.ResumeFindOne = Resume.findOne;
    originals.HistoryFindOneAndDelete = AnswerHistory.findOneAndDelete;

    Session.findById = (id) => chain(String(id) === String(sessionAId) ? sessionADoc : null);
    User.findById = (id) => chain(String(id) === String(userAId) ? userADoc : null);

    EmailDraft.findOne = (q) =>
      chain(
        draftsB.find((d) => String(d._id) === String(q._id) && String(d.userId) === String(q.userId)) ||
          null
      );
    EmailDraft.findOneAndDelete = (q) =>
      chain(
        draftsB.find((d) => String(d._id) === String(q._id) && String(d.userId) === String(q.userId)) ||
          null
      );
    CoverLetterSnippet.findOneAndUpdate = (q) =>
      chain(
        snippetsB.find((s) => String(s._id) === String(q._id) && String(s.userId) === String(q.userId)) ||
          null
      );
    CoverLetterSnippet.findOneAndDelete = (q) =>
      chain(
        snippetsB.find((s) => String(s._id) === String(q._id) && String(s.userId) === String(q.userId)) ||
          null
      );
    Job.findOne = (q) =>
      chain(
        jobsB.find((j) => String(j._id) === String(q._id) && String(j.userId) === String(q.userId)) ||
          null
      );
    Resume.findOne = (q) =>
      chain(
        resumesB.find((r) => String(r._id) === String(q._id) && String(r.userId) === String(q.userId)) ||
          null
      );
    AnswerHistory.findOneAndDelete = (q) =>
      chain(
        historyB.find((h) => String(h._id) === String(q._id) && String(h.userId) === String(q.userId)) ||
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
    EmailDraft.findOne = originals.DraftFindOne;
    EmailDraft.findOneAndDelete = originals.DraftFindOneAndDelete;
    CoverLetterSnippet.findOneAndUpdate = originals.SnippetFindOneAndUpdate;
    CoverLetterSnippet.findOneAndDelete = originals.SnippetFindOneAndDelete;
    Job.findOne = originals.JobFindOne;
    Resume.findOne = originals.ResumeFindOne;
    AnswerHistory.findOneAndDelete = originals.HistoryFindOneAndDelete;
    server?.close();
  });

  it('prevents User A from modifying or deleting User B drafts and snippets', async () => {
    const patchDraft = await fetch(`${baseUrl}/api/v1/drafts/${draftBId}`, {
      method: 'PATCH',
      headers: {
        'Content-Type': 'application/json',
        Cookie: cookieHeader,
        'X-CSRF-Token': csrfToken,
      },
      body: JSON.stringify({ body: 'hijack' }),
    });
    assert.equal(patchDraft.status, 404);

    const delDraft = await fetch(`${baseUrl}/api/v1/drafts/${draftBId}`, {
      method: 'DELETE',
      headers: { Cookie: cookieHeader, 'X-CSRF-Token': csrfToken },
    });
    assert.equal(delDraft.status, 404);

    const putSnippet = await fetch(`${baseUrl}/api/v1/snippets/${snippetBId}`, {
      method: 'PUT',
      headers: {
        'Content-Type': 'application/json',
        Cookie: cookieHeader,
        'X-CSRF-Token': csrfToken,
      },
      body: JSON.stringify({ title: 'hack', content: 'tampered content' }),
    });
    assert.equal(putSnippet.status, 404);
  });

  it('prevents User A from reading User B job snapshots, job verdict, or exporting User B resume', async () => {
    const snapRes = await fetch(`${baseUrl}/api/v1/jobs/${jobBId}/snapshots`, {
      headers: { Cookie: cookieHeader },
    });
    assert.equal(snapRes.status, 404);

    const verdictRes = await fetch(`${baseUrl}/api/v1/jobs/${jobBId}/verdict`, {
      headers: { Cookie: cookieHeader },
    });
    assert.equal(verdictRes.status, 404);

    const exportPdfRes = await fetch(`${baseUrl}/api/v1/export/pdf`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Cookie: cookieHeader,
        'X-CSRF-Token': csrfToken,
      },
      body: JSON.stringify({ resumeId: String(resumeBId) }),
    });
    assert.equal(exportPdfRes.status, 404);

    const delHistoryRes = await fetch(`${baseUrl}/api/v1/profile/answer-history/${historyBId}`, {
      method: 'DELETE',
      headers: { Cookie: cookieHeader, 'X-CSRF-Token': csrfToken },
    });
    assert.equal(delHistoryRes.status, 404);
  });
});
