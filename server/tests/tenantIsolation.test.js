import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import mongoose from 'mongoose';
import { createApp } from '../src/app.js';
import { User } from '../src/models/User.js';
import { Session } from '../src/models/Session.js';
import { Profile } from '../src/models/Profile.js';
import { Job } from '../src/models/Job.js';
import { Resume } from '../src/models/Resume.js';
import { SavedAnswer } from '../src/models/SavedAnswer.js';
import { signAccessToken } from '../src/middleware/auth.js';
import { encryptDataKey, encryptField, generateDataKey } from '../src/utils/encryption.js';
import { env } from '../src/config/env.js';

/**
 * Tenant isolation test:
 * Verifies User A cannot read, modify, or delete User B's Jobs, Resumes, or SavedAnswers.
 */
describe('tenant isolation (User A cannot access User B data)', () => {
  let server;
  let baseUrl;

  const userAId = new mongoose.Types.ObjectId();
  const userBId = new mongoose.Types.ObjectId();
  const sessionAId = new mongoose.Types.ObjectId();
  const jobBId = new mongoose.Types.ObjectId();
  const resumeBId = new mongoose.Types.ObjectId();
  const answerBId = new mongoose.Types.ObjectId();

  const dekA = generateDataKey();
  const dekB = generateDataKey();

  const userADoc = {
    _id: userAId,
    name: 'Alice',
    emailEncrypted: encryptField('alice@example.com', dekA),
    emailVerified: true,
    twoFactorEnabled: false,
    privacyMode: true,
    dataKeyCiphertext: encryptDataKey(dekA),
    dataKeyVersion: env.activeMasterKeyVersion,
  };

  const sessionADoc = {
    _id: sessionAId,
    userId: userAId,
    revokedAt: null,
    expiresAt: new Date(Date.now() + 60_000),
  };

  const dbJobs = [
    {
      _id: jobBId,
      userId: userBId,
      company: 'SecretCorp',
      title: 'Principal Engineer',
      status: 'Interview',
      jdTextEncrypted: encryptField('Confidential User B JD', dekB),
      notesEncrypted: encryptField('Confidential User B Notes', dekB),
    },
  ];

  const dbResumes = [
    {
      _id: resumeBId,
      userId: userBId,
      isMaster: true,
      title: 'Bob Master Resume',
      rawTextEncrypted: encryptField('Bob secret resume text', dekB),
      encryptedFileKey: '00000000-0000-0000-0000-000000000001.enc',
    },
  ];

  const dbAnswers = [
    {
      _id: answerBId,
      userId: userBId,
      keywordEncrypted: encryptField('salary', dekB),
      answerEncrypted: encryptField('50 LPA', dekB),
    },
  ];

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

  const originals = {};
  const accessTokenA = signAccessToken({ userId: userAId, sessionId: sessionAId });
  const csrfToken = 'test-csrf-token-1234567890';
  const cookieHeader = `jobpilot_access=${accessTokenA}; jobpilot_csrf=${csrfToken}`;

  before(async () => {
    originals.SessionFindById = Session.findById;
    originals.UserFindById = User.findById;
    originals.JobFindOne = Job.findOne;
    originals.JobFindOneAndDelete = Job.findOneAndDelete;
    originals.ResumeFindOne = Resume.findOne;
    originals.ResumeFindOneAndDelete = Resume.findOneAndDelete;
    originals.SavedAnswerFindOneAndUpdate = SavedAnswer.findOneAndUpdate;
    originals.SavedAnswerFindOneAndDelete = SavedAnswer.findOneAndDelete;
    originals.ProfileFindOne = Profile.findOne;

    Session.findById = (id) => chain(String(id) === String(sessionAId) ? sessionADoc : null);
    User.findById = (id) => chain(String(id) === String(userAId) ? userADoc : null);

    Job.findOne = (query) =>
      chain(
        dbJobs.find(
          (j) => String(j._id) === String(query._id) && String(j.userId) === String(query.userId)
        ) || null
      );
    Job.findOneAndDelete = (query) =>
      chain(
        dbJobs.find(
          (j) => String(j._id) === String(query._id) && String(j.userId) === String(query.userId)
        ) || null
      );
    Resume.findOne = (query) =>
      chain(
        dbResumes.find(
          (r) => String(r._id) === String(query._id) && String(r.userId) === String(query.userId)
        ) || null
      );
    Resume.findOneAndDelete = (query) =>
      chain(
        dbResumes.find(
          (r) => String(r._id) === String(query._id) && String(r.userId) === String(query.userId)
        ) || null
      );
    SavedAnswer.findOneAndUpdate = (query) =>
      chain(
        dbAnswers.find(
          (a) => String(a._id) === String(query._id) && String(a.userId) === String(query.userId)
        ) || null
      );
    SavedAnswer.findOneAndDelete = (query) =>
      chain(
        dbAnswers.find(
          (a) => String(a._id) === String(query._id) && String(a.userId) === String(query.userId)
        ) || null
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
    Job.findOneAndDelete = originals.JobFindOneAndDelete;
    Resume.findOne = originals.ResumeFindOne;
    Resume.findOneAndDelete = originals.ResumeFindOneAndDelete;
    SavedAnswer.findOneAndUpdate = originals.SavedAnswerFindOneAndUpdate;
    SavedAnswer.findOneAndDelete = originals.SavedAnswerFindOneAndDelete;
    Profile.findOne = originals.ProfileFindOne;
    server?.close();
  });

  it('prevents User A from reading, updating, or deleting User B jobs', async () => {
    const getRes = await fetch(`${baseUrl}/api/v1/jobs/${jobBId}`, {
      headers: { Cookie: cookieHeader },
    });
    assert.equal(getRes.status, 404);

    const patchRes = await fetch(`${baseUrl}/api/v1/jobs/${jobBId}`, {
      method: 'PATCH',
      headers: {
        'Content-Type': 'application/json',
        Cookie: cookieHeader,
        'X-CSRF-Token': csrfToken,
      },
      body: JSON.stringify({ status: 'Offer' }),
    });
    assert.equal(patchRes.status, 404);

    const delRes = await fetch(`${baseUrl}/api/v1/jobs/${jobBId}`, {
      method: 'DELETE',
      headers: { Cookie: cookieHeader, 'X-CSRF-Token': csrfToken },
    });
    assert.equal(delRes.status, 404);
  });

  it('prevents User A from reading, signing downloads for, or deleting User B resumes', async () => {
    const getRes = await fetch(`${baseUrl}/api/v1/resumes/${resumeBId}`, {
      headers: { Cookie: cookieHeader },
    });
    assert.equal(getRes.status, 404);

    const urlRes = await fetch(`${baseUrl}/api/v1/resumes/${resumeBId}/file-url`, {
      headers: { Cookie: cookieHeader },
    });
    assert.equal(urlRes.status, 404);

    const delRes = await fetch(`${baseUrl}/api/v1/resumes/${resumeBId}`, {
      method: 'DELETE',
      headers: { Cookie: cookieHeader, 'X-CSRF-Token': csrfToken },
    });
    assert.equal(delRes.status, 404);
  });

  it('prevents User A from updating or deleting User B saved answers', async () => {
    const putRes = await fetch(`${baseUrl}/api/v1/profile/answers/${answerBId}`, {
      method: 'PUT',
      headers: {
        'Content-Type': 'application/json',
        Cookie: cookieHeader,
        'X-CSRF-Token': csrfToken,
      },
      body: JSON.stringify({ keyword: 'hack', answer: 'nope' }),
    });
    assert.equal(putRes.status, 404);

    const delRes = await fetch(`${baseUrl}/api/v1/profile/answers/${answerBId}`, {
      method: 'DELETE',
      headers: { Cookie: cookieHeader, 'X-CSRF-Token': csrfToken },
    });
    assert.equal(delRes.status, 404);
  });
});
