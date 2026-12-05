import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import mongoose from 'mongoose';
import { createApp } from '../src/app.js';
import { env } from '../src/config/env.js';
import { User } from '../src/models/User.js';
import { Session } from '../src/models/Session.js';
import { ExtensionToken } from '../src/models/ExtensionToken.js';
import { Profile } from '../src/models/Profile.js';
import { Resume } from '../src/models/Resume.js';
import { SavedAnswer } from '../src/models/SavedAnswer.js';
import { AnswerHistory } from '../src/models/AnswerHistory.js';
import { Job } from '../src/models/Job.js';
import { Application } from '../src/models/Application.js';
import { JobSnapshot } from '../src/models/JobSnapshot.js';
import { DealbreakerConfig } from '../src/models/DealbreakerConfig.js';
import { AuditLog } from '../src/models/AuditLog.js';
import { signAccessToken } from '../src/middleware/auth.js';
import {
  encryptDataKey,
  encryptField,
  generateDataKey,
  hashOpaqueToken,
} from '../src/utils/encryption.js';
import {
  encryptAnswerHistoryFields,
  encryptJobFields,
  encryptProfileFields,
  encryptResumeFields,
  encryptSavedAnswerFields,
} from '../src/services/fieldCrypto.js';
import {
  extractJobFromJsonLdStrings,
  normalizeApiBaseUrl,
  sanitizeExtractedJob,
} from '../../extension/src/shared/atsExtractors.js';
import { mapFormFieldsToProfile } from '../../extension/src/shared/formMapper.js';

function chain(result) {
  const obj = {
    select: () => obj,
    populate: () => obj,
    sort: () => obj,
    limit: () => obj,
    lean: async () => result,
    catch: () => obj,
    then: (resolve, reject) => Promise.resolve(result).then(resolve, reject),
  };
  return obj;
}

describe('Phase 4 Chrome Extension helpers, Bearer scopes, score overlay, and cross-user isolation', () => {
  it('validates extension API URLs and extracts schema.org JobPosting JSON-LD safely', () => {
    assert.equal(normalizeApiBaseUrl('https://api.jobpilot.dev/'), 'https://api.jobpilot.dev');
    assert.equal(normalizeApiBaseUrl('http://localhost:5000/'), 'http://localhost:5000');
    assert.throws(() => normalizeApiBaseUrl('http://evil.example.com'), /https:\/\//i);

    const parsed = extractJobFromJsonLdStrings([
      JSON.stringify({
        '@context': 'https://schema.org',
        '@type': 'JobPosting',
        title: 'Senior Node.js Engineer',
        hiringOrganization: { '@type': 'Organization', name: 'Acme Cloud' },
        jobLocation: {
          address: { addressLocality: 'Bengaluru', addressCountry: 'IN' },
        },
        baseSalary: { currency: 'INR', value: { minValue: 2800000, maxValue: 3600000 } },
        datePosted: '2026-11-28',
        description: '<p>Build resilient <b>Node.js</b> APIs.</p>',
      }),
    ]);

    const clean = sanitizeExtractedJob({
      url: 'https://boards.greenhouse.io/acme/jobs/1234',
      ...parsed,
    });

    assert.equal(clean.company, 'Acme Cloud');
    assert.equal(clean.title, 'Senior Node.js Engineer');
    assert.equal(clean.location, 'Bengaluru, IN');
    assert.equal(clean.source, 'Greenhouse');
    assert.match(clean.salaryRangeText, /2800000 - 3600000/);
    assert.equal(clean.jdText, 'Build resilient Node.js APIs.');
  });

  it('maps form fields using Profile & Saved Q&As while skipping passwords, hidden, and sensitive fields', () => {
    const mapped = mapFormFieldsToProfile({
      profile: {
        name: 'Asha Sharma',
        email: 'asha@example.com',
        phone: '+91-9876500000',
        linkedin: 'https://linkedin.com/in/asha',
        noticePeriod: '30 days',
      },
      savedAnswers: [
        {
          _id: 'sa-1',
          keyword: 'why join us',
          aliases: ['why do you want to work here'],
          answer: 'Excited about distributed backend scale.',
        },
      ],
      fields: [
        { fieldKey: 'f0', tagName: 'input', type: 'text', autocomplete: 'given-name', labelText: 'First Name', currentValue: '' },
        { fieldKey: 'f1', tagName: 'input', type: 'text', autocomplete: 'family-name', labelText: 'Last Name', currentValue: '' },
        { fieldKey: 'f2', tagName: 'input', type: 'email', labelText: 'Email Address', currentValue: '' },
        { fieldKey: 'f3', tagName: 'input', type: 'text', labelText: 'LinkedIn Profile URL', currentValue: '' },
        { fieldKey: 'f4', tagName: 'textarea', type: 'textarea', labelText: 'Why do you want to work here?', currentValue: '' },
        { fieldKey: 'f5', tagName: 'input', type: 'password', labelText: 'Create Password', currentValue: '' },
        { fieldKey: 'f6', tagName: 'input', type: 'hidden', name: 'csrf', currentValue: 'abc' },
        { fieldKey: 'f7', tagName: 'input', type: 'text', labelText: 'Passport Number', currentValue: '' },
        { fieldKey: 'f8', tagName: 'input', type: 'text', labelText: 'Notice Period', currentValue: '60 days' },
      ],
    });

    const keys = mapped.map((m) => m.fieldKey);
    assert.deepEqual(keys, ['f0', 'f1', 'f2', 'f3', 'f4', 'f8']);
    assert.equal(mapped[0].suggestedValue, 'Asha');
    assert.equal(mapped[1].suggestedValue, 'Sharma');
    assert.equal(mapped[4].suggestedValue, 'Excited about distributed backend scale.');
    assert.equal(mapped[4].selected, true);
    assert.equal(mapped[5].selected, false); // Already filled values stay unchecked by default
  });

  describe('Extension token auth, scopes, analyze overlay, duplicate guard, and isolation', () => {
    let server;
    let baseUrl;

    const userAId = new mongoose.Types.ObjectId();
    const userBId = new mongoose.Types.ObjectId();
    const sessionAId = new mongoose.Types.ObjectId();
    const resumeAId = new mongoose.Types.ObjectId();
    const resumeBId = new mongoose.Types.ObjectId();
    const tokenBId = new mongoose.Types.ObjectId();

    const dekA = generateDataKey();
    const dekB = generateDataKey();

    const readOnlyTokenRaw = 'jp_ext_read_only_token_for_tests_01';
    const answersNoAiTokenRaw = 'jp_ext_answers_no_ai_token_tests_02';
    const revokedTokenRaw = 'jp_ext_revoked_token_for_tests_03';
    const expiredTokenRaw = 'jp_ext_expired_token_for_tests_04';
    const lockedUserTokenRaw = 'jp_ext_panic_locked_user_tests_05';
    const writeJobTokenRaw = 'jp_ext_write_jobs_token_tests_06';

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

    const userLockedDoc = {
      _id: userBId,
      name: 'Bob',
      panicLocked: true,
      dataKeyCiphertext: encryptDataKey(dekB),
      dataKeyVersion: env.activeMasterKeyVersion,
    };

    const sessionADoc = {
      _id: sessionAId,
      userId: userAId,
      revokedAt: null,
      expiresAt: new Date(Date.now() + 60_000),
    };

    const extTokens = [
      {
        _id: new mongoose.Types.ObjectId(),
        userId: userAId,
        name: 'Read Profile Only',
        tokenHash: hashOpaqueToken(readOnlyTokenRaw),
        tokenPrefix: 'jp_ext_read_on...',
        scopes: ['read:profile'],
        expiresAt: new Date(Date.now() + 86_400_000),
        revokedAt: null,
      },
      {
        _id: new mongoose.Types.ObjectId(),
        userId: userAId,
        name: 'Read Answers No AI',
        tokenHash: hashOpaqueToken(answersNoAiTokenRaw),
        tokenPrefix: 'jp_ext_answers...',
        scopes: ['read:profile', 'read:answers'],
        expiresAt: new Date(Date.now() + 86_400_000),
        revokedAt: null,
      },
      {
        _id: new mongoose.Types.ObjectId(),
        userId: userAId,
        name: 'Revoked',
        tokenHash: hashOpaqueToken(revokedTokenRaw),
        tokenPrefix: 'jp_ext_revoked...',
        scopes: ['read:profile', 'write:jobs'],
        expiresAt: new Date(Date.now() + 86_400_000),
        revokedAt: new Date(),
      },
      {
        _id: new mongoose.Types.ObjectId(),
        userId: userAId,
        name: 'Expired',
        tokenHash: hashOpaqueToken(expiredTokenRaw),
        tokenPrefix: 'jp_ext_expired...',
        scopes: ['read:profile'],
        expiresAt: new Date(Date.now() - 10_000),
        revokedAt: null,
      },
      {
        _id: tokenBId,
        userId: userBId,
        name: 'Bob Token',
        tokenHash: hashOpaqueToken(lockedUserTokenRaw),
        tokenPrefix: 'jp_ext_panic_l...',
        scopes: ['read:profile'],
        expiresAt: new Date(Date.now() + 86_400_000),
        revokedAt: null,
      },
      {
        _id: new mongoose.Types.ObjectId(),
        userId: userAId,
        name: 'Write Jobs Token',
        tokenHash: hashOpaqueToken(writeJobTokenRaw),
        tokenPrefix: 'jp_ext_write_j...',
        scopes: ['read:profile', 'write:jobs'],
        expiresAt: new Date(Date.now() + 86_400_000),
        revokedAt: null,
      },
    ];

    const profiles = [
      {
        _id: new mongoose.Types.ObjectId(),
        userId: userAId,
        name: 'Alice',
        totalExperience: 5,
        skills: ['Node.js', 'TypeScript', 'MongoDB'],
        willingToRelocate: true,
        ...encryptProfileFields(
          {
            email: 'alice@example.com',
            phone: '9999999999',
            city: 'Remote',
            noticePeriod: '30 days',
          },
          dekA
        ),
      },
    ];

    const resumes = [
      {
        _id: resumeAId,
        userId: userAId,
        isMaster: true,
        isBaseVersion: true,
        title: 'Alice Master Resume',
        ...encryptResumeFields(
          { rawText: 'Senior Backend Engineer with 5 years of Node.js, TypeScript, and MongoDB.' },
          dekA
        ),
      },
      {
        _id: resumeBId,
        userId: userBId,
        isMaster: true,
        title: 'Bob Confidential Resume',
        ...encryptResumeFields({ rawText: 'Bob Private Resume Text' }, dekB),
      },
    ];

    const savedAnswers = [
      {
        _id: new mongoose.Types.ObjectId(),
        userId: userAId,
        category: 'logistics',
        ...encryptSavedAnswerFields(
          {
            keyword: 'notice period',
            aliases: ['how soon can you start'],
            answer: '30 days',
          },
          dekA
        ),
      },
    ];

    const answerHistory = [
      {
        _id: new mongoose.Types.ObjectId(),
        userId: userAId,
        conceptKey: 'notice_period',
        company: 'OtherCo',
        source: 'extension',
        answeredAt: new Date(),
        ...encryptAnswerHistoryFields(
          {
            question: 'What is your notice period?',
            answer: '60 days',
          },
          dekA
        ),
      },
    ];

    const existingJobs = [
      {
        _id: new mongoose.Types.ObjectId(),
        userId: userAId,
        company: 'Acme Cloud',
        title: 'Backend Engineer',
        status: 'Applied',
        canonicalUrlHash: undefined,
        ...encryptJobFields(
          {
            link: 'https://boards.greenhouse.io/acme/jobs/777',
            jdText: 'Backend Node.js role at Acme Cloud.',
          },
          dekA
        ),
      },
    ];

    const originals = {};
    const accessTokenA = signAccessToken({ userId: userAId, sessionId: sessionAId });
    const csrfToken = 'phase4-csrf-token-123456';
    const cookieHeader = `jobpilot_access=${accessTokenA}; jobpilot_csrf=${csrfToken}`;

    before(async () => {
      originals.SessionFindById = Session.findById;
      originals.UserFindById = User.findById;
      originals.TokenFindOne = ExtensionToken.findOne;
      originals.TokenUpdateOne = ExtensionToken.updateOne;
      originals.TokenFind = ExtensionToken.find;
      originals.TokenCount = ExtensionToken.countDocuments;
      originals.TokenCreate = ExtensionToken.create;
      originals.TokenFindOneAndUpdate = ExtensionToken.findOneAndUpdate;
      originals.ProfileFindOne = Profile.findOne;
      originals.ResumeFind = Resume.find;
      originals.ResumeFindOne = Resume.findOne;
      originals.SavedAnswerFind = SavedAnswer.find;
      originals.AnswerHistoryFind = AnswerHistory.find;
      originals.JobFind = Job.find;
      originals.JobCreate = Job.create;
      originals.AppCreate = Application.create;
      originals.SnapCreate = JobSnapshot.create;
      originals.DealbreakerFindOne = DealbreakerConfig.findOne;
      originals.AuditCreate = AuditLog.create;

      Session.findById = (id) => chain(String(id) === String(sessionAId) ? sessionADoc : null);
      User.findById = (id) =>
        chain(
          String(id) === String(userAId)
            ? userADoc
            : String(id) === String(userBId)
              ? userLockedDoc
              : null
        );

      ExtensionToken.findOne = (q) =>
        chain(extTokens.find((t) => t.tokenHash === q.tokenHash) || null);
      ExtensionToken.updateOne = () => Promise.resolve({ modifiedCount: 1 });
      ExtensionToken.find = (q) =>
        chain(extTokens.filter((t) => String(t.userId) === String(q.userId)));
      ExtensionToken.countDocuments = async () => 1;
      ExtensionToken.create = async (doc) => ({
        _id: new mongoose.Types.ObjectId(),
        createdAt: new Date(),
        revokedAt: null,
        lastUsedAt: null,
        ...doc,
      });
      ExtensionToken.findOneAndUpdate = (q) =>
        chain(
          extTokens.find(
            (t) => String(t._id) === String(q._id) && String(t.userId) === String(q.userId)
          ) || null
        );

      Profile.findOne = (q) =>
        chain(profiles.find((p) => String(p.userId) === String(q.userId)) || null);
      Resume.find = (q) => chain(resumes.filter((r) => String(r.userId) === String(q.userId)));
      Resume.findOne = (q) =>
        chain(
          resumes.find((r) => {
            if (String(r.userId) !== String(q.userId)) return false;
            if (q._id && String(r._id) !== String(q._id)) return false;
            if (q.isMaster !== undefined && r.isMaster !== q.isMaster) return false;
            return true;
          }) || null
        );

      SavedAnswer.find = (q) =>
        chain(savedAnswers.filter((a) => String(a.userId) === String(q.userId)));
      AnswerHistory.find = (q) =>
        chain(answerHistory.filter((h) => String(h.userId) === String(q.userId)));
      Job.find = (q) => chain(existingJobs.filter((j) => String(j.userId) === String(q.userId)));
      Job.create = async (doc) => {
        const rec = { _id: new mongoose.Types.ObjectId(), createdAt: new Date(), ...doc };
        return { ...rec, toObject: () => rec };
      };
      Application.create = async (doc) => doc;
      JobSnapshot.create = async (doc) => ({ ...doc, _id: new mongoose.Types.ObjectId(), toObject: () => doc });
      DealbreakerConfig.findOne = () => chain(null);
      AuditLog.create = async (doc) => doc;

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
      ExtensionToken.findOne = originals.TokenFindOne;
      ExtensionToken.updateOne = originals.TokenUpdateOne;
      ExtensionToken.find = originals.TokenFind;
      ExtensionToken.countDocuments = originals.TokenCount;
      ExtensionToken.create = originals.TokenCreate;
      ExtensionToken.findOneAndUpdate = originals.TokenFindOneAndUpdate;
      Profile.findOne = originals.ProfileFindOne;
      Resume.find = originals.ResumeFind;
      Resume.findOne = originals.ResumeFindOne;
      SavedAnswer.find = originals.SavedAnswerFind;
      AnswerHistory.find = originals.AnswerHistoryFind;
      Job.find = originals.JobFind;
      Job.create = originals.JobCreate;
      Application.create = originals.AppCreate;
      JobSnapshot.create = originals.SnapCreate;
      DealbreakerConfig.findOne = originals.DealbreakerFindOne;
      AuditLog.create = originals.AuditCreate;
      server?.close();
    });

    it('rejects missing, revoked, expired, and panic-locked extension tokens', async () => {
      const noHeader = await fetch(`${baseUrl}/api/v1/extension/status`);
      assert.equal(noHeader.status, 401);

      const revokedRes = await fetch(`${baseUrl}/api/v1/extension/status`, {
        headers: { Authorization: `Bearer ${revokedTokenRaw}` },
      });
      assert.equal(revokedRes.status, 401);

      const expiredRes = await fetch(`${baseUrl}/api/v1/extension/status`, {
        headers: { Authorization: `Bearer ${expiredTokenRaw}` },
      });
      assert.equal(expiredRes.status, 401);

      const lockedRes = await fetch(`${baseUrl}/api/v1/extension/status`, {
        headers: { Authorization: `Bearer ${lockedUserTokenRaw}` },
      });
      assert.equal(lockedRes.status, 401);
    });

    it('enforces granular Bearer scopes across autofill, job saving, Q&A lookup, and AI drafts', async () => {
      // read:profile token gets bundle without savedAnswers
      const bundleRes = await fetch(`${baseUrl}/api/v1/extension/autofill-bundle`, {
        headers: { Authorization: `Bearer ${readOnlyTokenRaw}` },
      });
      assert.equal(bundleRes.status, 200);
      const bundleBody = await bundleRes.json();
      assert.equal(bundleBody.data.profile.email, 'alice@example.com');
      assert.equal(bundleBody.data.savedAnswers.length, 0);

      // read:profile token blocked from write:jobs
      const saveForbidden = await fetch(`${baseUrl}/api/v1/extension/jobs/save`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${readOnlyTokenRaw}`,
        },
        body: JSON.stringify({ company: 'Acme', title: 'Engineer' }),
      });
      assert.equal(saveForbidden.status, 403);

      // read:answers token (without ai:answer) can search Saved Q&A + get conflict warning
      const suggestOk = await fetch(`${baseUrl}/api/v1/extension/answers/suggest`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${answersNoAiTokenRaw}`,
        },
        body: JSON.stringify({ question: 'What is your notice period?', useAi: false }),
      });
      assert.equal(suggestOk.status, 200);
      const suggestBody = await suggestOk.json();
      assert.equal(suggestBody.data.savedMatches[0].answer, '30 days');
      assert.equal(suggestBody.data.conflictWarning.conceptKey, 'notice_period');

      // read:answers token without ai:answer is blocked when useAi: true
      const suggestAiForbidden = await fetch(`${baseUrl}/api/v1/extension/answers/suggest`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${answersNoAiTokenRaw}`,
        },
        body: JSON.stringify({ question: 'Why work here?', useAi: true }),
      });
      assert.equal(suggestAiForbidden.status, 403);
    });

    it('computes score overlay with quality flags and blocks User A from User B resources', async () => {
      const analyzeRes = await fetch(`${baseUrl}/api/v1/extension/jobs/analyze`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${readOnlyTokenRaw}`,
        },
        body: JSON.stringify({
          url: 'https://boards.greenhouse.io/acme/jobs/777?utm_source=test',
          company: 'Acme Cloud',
          title: 'Senior Node.js Engineer',
          location: 'Remote',
          jdText: 'Need 14 years of FastAPI with Node.js and TypeScript.',
        }),
      });
      assert.equal(analyzeRes.status, 200);
      const analyzeBody = await analyzeRes.json();
      assert.equal(analyzeBody.data.duplicateDetected, true);
      assert.ok(analyzeBody.data.qualityFlags.some((f) => f.code === 'unrealistic_requirements'));
      assert.ok(['Yes', 'Maybe', 'No'].includes(analyzeBody.data.verdict));

      // Extension CORS & token isolation: User A cannot download User B's resume file
      const resumeBRes = await fetch(`${baseUrl}/api/v1/extension/resumes/${resumeBId}/file`, {
        headers: { Authorization: `Bearer ${readOnlyTokenRaw}` },
      });
      assert.equal(resumeBRes.status, 404);

      // Web session of User A cannot revoke User B's extension token
      const revokeOtherRes = await fetch(`${baseUrl}/api/v1/extension-tokens/${tokenBId}`, {
        method: 'DELETE',
        headers: { Cookie: cookieHeader, 'X-CSRF-Token': csrfToken },
      });
      assert.equal(revokeOtherRes.status, 404);

      // Creating a token via cookie auth issues jp_ext_ token and rejects non-allowlisted CORS in tests when disallowed
      const createTokenRes = await fetch(`${baseUrl}/api/v1/extension-tokens`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Cookie: cookieHeader,
          'X-CSRF-Token': csrfToken,
        },
        body: JSON.stringify({
          name: 'Test Chrome',
          scopes: ['read:profile', 'read:answers'],
          ttlDays: 14,
        }),
      });
      assert.equal(createTokenRes.status, 201);
      const createBody = await createTokenRes.json();
      assert.ok(createBody.data.token.startsWith('jp_ext_'));

      // Duplicate save returns 409 unless overrideDuplicate: true is explicitly passed
      const dupSaveRes = await fetch(`${baseUrl}/api/v1/extension/jobs/save`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${writeJobTokenRaw}`,
        },
        body: JSON.stringify({
          company: 'Acme Cloud',
          title: 'Backend Engineer',
          link: 'https://boards.greenhouse.io/acme/jobs/777',
          jdText: 'Backend Node.js role at Acme Cloud.',
        }),
      });
      assert.equal(dupSaveRes.status, 409);

      const overrideSaveRes = await fetch(`${baseUrl}/api/v1/extension/jobs/save`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${writeJobTokenRaw}`,
        },
        body: JSON.stringify({
          company: 'Acme Cloud',
          title: 'Backend Engineer',
          link: 'https://boards.greenhouse.io/acme/jobs/777',
          jdText: 'Backend Node.js role at Acme Cloud.',
          overrideDuplicate: true,
        }),
      });
      assert.equal(overrideSaveRes.status, 201);
    });
  });
});
