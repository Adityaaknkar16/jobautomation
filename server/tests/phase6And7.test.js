import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import mongoose from 'mongoose';
import { createApp } from '../src/app.js';
import { env } from '../src/config/env.js';
import { User } from '../src/models/User.js';
import { Session } from '../src/models/Session.js';
import { Contact } from '../src/models/Contact.js';
import { Job } from '../src/models/Job.js';
import { CompanyResearch } from '../src/models/CompanyResearch.js';
import { EmailDraft } from '../src/models/EmailDraft.js';
import { OAuthToken } from '../src/models/OAuthToken.js';
import { signAccessToken } from '../src/middleware/auth.js';
import { encryptDataKey, encryptField, generateDataKey } from '../src/utils/encryption.js';
import {
  decryptCompanyResearchDoc,
  decryptContactDoc,
  encryptCompanyResearchFields,
  encryptContactFields,
  encryptDraftFields,
} from '../src/services/fieldCrypto.js';
import {
  buildBaselineCompanyCard,
  computeLinkedInKeywordGaps,
} from '../src/services/researchAndLinkedinService.js';
import {
  buildGmailDraftRawBase64Url,
  createCalendarInterviewEventViaApi,
  createGmailDraftViaApi,
  GOOGLE_OAUTH_SCOPES,
  sanitizeMimeHeaderValue,
  signOAuthStateToken,
  verifyOAuthStateToken,
} from '../src/services/googleOAuthService.js';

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

describe('Phase 6 & 7 Networking, Growth, Google OAuth Security & Cross-User Isolation', () => {
  it('round-trips DEK encryption for Contacts and Company Research cards cleanly', () => {
    const dek = generateDataKey();

    const contactEnc = encryptContactFields(
      {
        name: 'Priya Nair',
        email: 'priya@acme.com',
        phone: '+91-9876543210',
        linkedinUrl: 'https://linkedin.com/in/priyanair',
        notes: 'Met at React India; offered backend team referral.',
      },
      dek
    );
    assert.ok(contactEnc.nameEncrypted.startsWith('enc:v1:dek1:'));
    assert.doesNotMatch(contactEnc.emailEncrypted, /priya/);

    const contactDec = decryptContactDoc(
      { _id: 'c1', company: 'Acme', relationship: 'referral', ...contactEnc },
      dek
    );
    assert.equal(contactDec.name, 'Priya Nair');
    assert.equal(contactDec.email, 'priya@acme.com');

    const cardEnc = encryptCompanyResearchFields(
      { overview: 'API-first startup', smartQuestions: ['How are deploys rolled out?'] },
      dek
    );
    const cardDec = decryptCompanyResearchDoc({ _id: 'cc1', company: 'Acme', ...cardEnc }, dek);
    assert.equal(cardDec.card.overview, 'API-first startup');
  });

  it('builds deterministic baseline company cards and finds missing LinkedIn keywords', () => {
    const card = buildBaselineCompanyCard({
      company: 'NovaStack',
      role: 'Senior Backend Engineer',
      jdText: 'Remote friendly team building Kubernetes microservices in TypeScript and PostgreSQL.',
    });
    assert.match(card.overview, /NovaStack/);
    assert.match(card.engineeringCulture, /kubernetes/i);
    assert.ok(card.smartQuestions.length >= 2);

    const gaps = computeLinkedInKeywordGaps({
      currentText: 'Senior Engineer building React web interfaces.',
      profileSkills: ['React', 'Node.js', 'MongoDB', 'TypeScript'],
      targetRole: 'Senior Full-Stack Engineer',
    });
    assert.ok(gaps.includes('Node.js'));
    assert.ok(gaps.includes('MongoDB'));
    assert.ok(!gaps.includes('React'));
  });

  it('enforces least-privilege Google OAuth scopes, state JWT verification, CRLF header sanitization, and token refresh', async () => {
    assert.deepEqual(GOOGLE_OAUTH_SCOPES.google_gmail, [
      'https://www.googleapis.com/auth/gmail.compose',
    ]);
    assert.deepEqual(GOOGLE_OAUTH_SCOPES.google_calendar, [
      'https://www.googleapis.com/auth/calendar.events',
    ]);

    const stateToken = signOAuthStateToken({
      userId: 'user-123',
      provider: 'google_gmail',
      nonce: 'nonce-abc',
    });
    const verified = verifyOAuthStateToken(stateToken);
    assert.equal(verified.sub, 'user-123');
    assert.equal(verified.nonce, 'nonce-abc');
    assert.throws(() => verifyOAuthStateToken(`${stateToken}tamper`));

    // Prevent CRLF header injection in Gmail MIME drafts
    assert.equal(
      sanitizeMimeHeaderValue('hr@acme.com\r\nBcc: spy@evil.com'),
      'hr@acme.com Bcc: spy@evil.com'
    );
    const rawB64 = buildGmailDraftRawBase64Url({
      to: 'hr@acme.com\r\nBcc: attacker@evil.com',
      subject: 'Hello\r\nCc: leak@evil.com',
      body: 'Draft body',
    });
    const decodedMime = Buffer.from(rawB64, 'base64url').toString('utf8');
    const [headersBlock] = decodedMime.split('\r\n\r\n');
    const headerLines = headersBlock.split('\r\n');
    assert.ok(!headerLines.some((l) => /^Bcc:/i.test(l) || /^Cc:/i.test(l)));

    // Verify token refresh + draft-only Gmail call + Calendar event call
    const dek = generateDataKey();
    const userId = new mongoose.Types.ObjectId();
    const origFindOne = OAuthToken.findOne;

    let savedAccessCipher = '';
    const gmailDoc = {
      userId,
      provider: 'google_gmail',
      accessTokenEncrypted: encryptField('expired-access-tok', dek),
      refreshTokenEncrypted: encryptField('valid-refresh-tok', dek),
      expiresAt: new Date(Date.now() - 10_000), // expired -> triggers refresh
      save: async function () {
        savedAccessCipher = this.accessTokenEncrypted;
      },
    };
    const calDoc = {
      userId,
      provider: 'google_calendar',
      accessTokenEncrypted: encryptField('fresh-cal-token', dek),
      refreshTokenEncrypted: '',
      expiresAt: new Date(Date.now() + 3600_000),
      save: async () => {},
    };

    OAuthToken.findOne = async (q) =>
      q.provider === 'google_gmail' ? gmailDoc : q.provider === 'google_calendar' ? calDoc : null;

    try {
      const seenUrls = [];
      const mockFetch = async (url) => {
        seenUrls.push(url);
        if (url === 'https://oauth2.googleapis.com/token') {
          return {
            ok: true,
            status: 200,
            text: JSON.stringify({ access_token: 'refreshed-gmail-tok', expires_in: 3600 }),
          };
        }
        if (url === 'https://gmail.googleapis.com/gmail/v1/users/me/drafts') {
          return {
            ok: true,
            status: 200,
            text: JSON.stringify({ id: 'draft-999', message: { id: 'msg-111' } }),
          };
        }
        if (url === 'https://www.googleapis.com/calendar/v3/calendars/primary/events') {
          return {
            ok: true,
            status: 200,
            text: JSON.stringify({ id: 'evt-555', htmlLink: 'https://calendar.google.com/event?eid=555' }),
          };
        }
        throw new Error(`Unexpected URL: ${url}`);
      };

      const draftOut = await createGmailDraftViaApi({
        userId,
        userDek: dek,
        to: 'hr@acme.com',
        subject: 'Follow up',
        body: 'Looking forward to hearing back.',
        fetchImpl: mockFetch,
      });
      assert.equal(draftOut.gmailDraftId, 'draft-999');
      assert.ok(savedAccessCipher.startsWith('enc:v1:dek1:'));
      assert.ok(!seenUrls.some((u) => u.includes('/messages/send')));

      const calOut = await createCalendarInterviewEventViaApi({
        userId,
        userDek: dek,
        title: 'Acme System Design',
        startIso: '2026-12-10T10:00:00Z',
        endIso: '2026-12-10T11:00:00Z',
        fetchImpl: mockFetch,
      });
      assert.equal(calOut.eventId, 'evt-555');
    } finally {
      OAuthToken.findOne = origFindOne;
    }
  });

  describe('Cross-user HTTP isolation & OAuth Login-CSRF protection', () => {
    let server;
    let baseUrl;

    const userAId = new mongoose.Types.ObjectId();
    const userBId = new mongoose.Types.ObjectId();
    const sessionAId = new mongoose.Types.ObjectId();

    const contactBId = new mongoose.Types.ObjectId();
    const jobBId = new mongoose.Types.ObjectId();
    const cardBId = new mongoose.Types.ObjectId();
    const draftBId = new mongoose.Types.ObjectId();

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

    const contactsB = [
      {
        _id: contactBId,
        userId: userBId,
        company: 'SecretCorp',
        ...encryptContactFields({ name: 'Bob Contact', email: 'bobc@secret.com' }, dekB),
      },
    ];
    const jobsB = [{ _id: jobBId, userId: userBId, company: 'SecretCorp', title: 'Staff Eng' }];
    const cardsB = [
      {
        _id: cardBId,
        userId: userBId,
        company: 'SecretCorp',
        ...encryptCompanyResearchFields({ overview: 'Secret' }, dekB),
      },
    ];
    const draftsB = [
      {
        _id: draftBId,
        userId: userBId,
        ...encryptDraftFields({ body: 'Bob Private Draft' }, dekB),
      },
    ];

    const originals = {};
    const accessTokenA = signAccessToken({ userId: userAId, sessionId: sessionAId });
    const csrfToken = 'phase67-csrf-token-123456';
    const cookieHeader = `jobpilot_access=${accessTokenA}; jobpilot_csrf=${csrfToken}`;

    before(async () => {
      originals.SessionFindById = Session.findById;
      originals.UserFindById = User.findById;
      originals.ContactFind = Contact.find;
      originals.ContactFindOne = Contact.findOne;
      originals.ContactDelete = Contact.findOneAndDelete;
      originals.JobFind = Job.find;
      originals.JobFindOne = Job.findOne;
      originals.CardFind = CompanyResearch.find;
      originals.CardDelete = CompanyResearch.findOneAndDelete;
      originals.DraftFindOne = EmailDraft.findOne;

      Session.findById = (id) => chain(String(id) === String(sessionAId) ? sessionADoc : null);
      User.findById = (id) => chain(String(id) === String(userAId) ? userADoc : null);

      Contact.find = (q) => chain(contactsB.filter((c) => String(c.userId) === String(q.userId)));
      Contact.findOne = (q) =>
        chain(
          contactsB.find((c) => String(c._id) === String(q._id) && String(c.userId) === String(q.userId)) ||
            null
        );
      Contact.findOneAndDelete = (q) =>
        chain(
          contactsB.find((c) => String(c._id) === String(q._id) && String(c.userId) === String(q.userId)) ||
            null
        );

      Job.find = (q) => chain(jobsB.filter((j) => String(j.userId) === String(q.userId)));
      Job.findOne = (q) =>
        chain(
          jobsB.find((j) => String(j._id) === String(q._id) && String(j.userId) === String(q.userId)) ||
            null
        );

      CompanyResearch.find = (q) => chain(cardsB.filter((c) => String(c.userId) === String(q.userId)));
      CompanyResearch.findOneAndDelete = (q) =>
        chain(
          cardsB.find((c) => String(c._id) === String(q._id) && String(c.userId) === String(q.userId)) ||
            null
        );

      EmailDraft.findOne = (q) =>
        chain(
          draftsB.find((d) => String(d._id) === String(q._id) && String(d.userId) === String(q.userId)) ||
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
      Contact.find = originals.ContactFind;
      Contact.findOne = originals.ContactFindOne;
      Contact.findOneAndDelete = originals.ContactDelete;
      Job.find = originals.JobFind;
      Job.findOne = originals.JobFindOne;
      CompanyResearch.find = originals.CardFind;
      CompanyResearch.findOneAndDelete = originals.CardDelete;
      EmailDraft.findOne = originals.DraftFindOne;
      server?.close();
    });

    it('isolates contacts, company research cards, drafts, and jobs per user', async () => {
      const listContacts = await fetch(`${baseUrl}/api/v1/contacts`, {
        headers: { Cookie: cookieHeader },
      });
      assert.equal(listContacts.status, 200);
      assert.equal((await listContacts.json()).data.contacts.length, 0);

      const patchContact = await fetch(`${baseUrl}/api/v1/contacts/${contactBId}`, {
        method: 'PATCH',
        headers: {
          'Content-Type': 'application/json',
          Cookie: cookieHeader,
          'X-CSRF-Token': csrfToken,
        },
        body: JSON.stringify({ role: 'Hijack' }),
      });
      assert.equal(patchContact.status, 404);

      const linkOtherJob = await fetch(`${baseUrl}/api/v1/contacts`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Cookie: cookieHeader,
          'X-CSRF-Token': csrfToken,
        },
        body: JSON.stringify({
          name: 'Test',
          company: 'Acme',
          linkedJobIds: [String(jobBId)],
        }),
      });
      assert.equal(linkOtherJob.status, 404);

      const delCard = await fetch(`${baseUrl}/api/v1/growth/company-cards/${cardBId}`, {
        method: 'DELETE',
        headers: { Cookie: cookieHeader, 'X-CSRF-Token': csrfToken },
      });
      assert.equal(delCard.status, 404);

      const gmailDraftOther = await fetch(`${baseUrl}/api/v1/google/gmail/create-draft`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Cookie: cookieHeader,
          'X-CSRF-Token': csrfToken,
        },
        body: JSON.stringify({ draftId: String(draftBId) }),
      });
      assert.equal(gmailDraftOther.status, 404);

      const calOtherJob = await fetch(`${baseUrl}/api/v1/google/calendar/interview-event`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Cookie: cookieHeader,
          'X-CSRF-Token': csrfToken,
        },
        body: JSON.stringify({
          jobId: String(jobBId),
          title: 'Interview',
          startIso: '2026-12-12T10:00:00Z',
          endIso: '2026-12-12T11:00:00Z',
        }),
      });
      assert.equal(calOtherJob.status, 404);
    });

    it('rejects Google OAuth callback without valid matching nonce cookie (Login-CSRF guard)', async () => {
      const stateToken = signOAuthStateToken({
        userId: String(userAId),
        provider: 'google_gmail',
        nonce: 'expected-nonce-123',
      });

      const missingCookieRes = await fetch(
        `${baseUrl}/api/v1/google/callback?code=authcode&state=${encodeURIComponent(stateToken)}`,
        { redirect: 'manual' }
      );
      assert.equal(missingCookieRes.status, 403);

      const mismatchCookieRes = await fetch(
        `${baseUrl}/api/v1/google/callback?code=authcode&state=${encodeURIComponent(stateToken)}`,
        {
          headers: { Cookie: 'jp_oauth_state=attacker-nonce' },
          redirect: 'manual',
        }
      );
      assert.equal(mismatchCookieRes.status, 403);
    });
  });
});
