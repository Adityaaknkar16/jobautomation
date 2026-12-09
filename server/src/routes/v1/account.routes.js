import express from 'express';
import ExcelJS from 'exceljs';
import { z } from 'zod';
import { env } from '../../config/env.js';
import { User } from '../../models/User.js';
import { Session } from '../../models/Session.js';
import { Profile } from '../../models/Profile.js';
import { Resume } from '../../models/Resume.js';
import { SavedAnswer } from '../../models/SavedAnswer.js';
import { Job } from '../../models/Job.js';
import { Application } from '../../models/Application.js';
import { AuditLog } from '../../models/AuditLog.js';
import { Passkey } from '../../models/Passkey.js';
import { WebAuthnChallenge } from '../../models/WebAuthnChallenge.js';
import { ExtensionToken } from '../../models/ExtensionToken.js';
import { OAuthToken } from '../../models/OAuthToken.js';
import { ApiKeySecret } from '../../models/ApiKeySecret.js';
import { AISpendingConfig } from '../../models/AISpendingConfig.js';
import { AIUsageLog } from '../../models/AIUsageLog.js';
import { JobSnapshot } from '../../models/JobSnapshot.js';
import { EmailDraft } from '../../models/EmailDraft.js';
import { CoverLetterSnippet } from '../../models/CoverLetterSnippet.js';
import { AnswerHistory } from '../../models/AnswerHistory.js';
import { DealbreakerConfig } from '../../models/DealbreakerConfig.js';
import { Source } from '../../models/Source.js';
import { DiscoveredJob } from '../../models/DiscoveredJob.js';
import { UserJob } from '../../models/UserJob.js';
import { ManualJob } from '../../models/ManualJob.js';
import { RoleProfile } from '../../models/RoleProfile.js';
import { SavedSearch } from '../../models/SavedSearch.js';
import { DiscoveryEvent } from '../../models/DiscoveryEvent.js';
import { AlertSettings } from '../../models/AlertSettings.js';
import { ForwardingInboxConfig } from '../../models/ForwardingInboxConfig.js';
import { InboundEmailEvent } from '../../models/InboundEmailEvent.js';
import { TelegramLinkToken } from '../../models/TelegramLinkToken.js';
import { InterviewPrep } from '../../models/InterviewPrep.js';
import { MockInterviewSession } from '../../models/MockInterviewSession.js';
import { InterviewDebrief } from '../../models/InterviewDebrief.js';
import { Offer } from '../../models/Offer.js';
import { Contact } from '../../models/Contact.js';
import { CompanyResearch } from '../../models/CompanyResearch.js';
import { clearSessionCookies, requireAuth } from '../../middleware/auth.js';
import { validate } from '../../middleware/validate.js';
import { ApiError } from '../../utils/apiError.js';
import { asyncHandler, sendSuccess } from '../../utils/apiResponse.js';
import {
  decryptField,
  encryptDataKey,
  encryptField,
  generateDataKey,
  rotateEnvelopeCiphertext,
  rotateFieldCiphertext,
} from '../../utils/encryption.js';
import { getStorageMetrics, pruneStorageData } from '../../services/storage/retentionService.js';
import { exportEncryptedUserArchive } from '../../scripts/encryptedExport.js';
import {
  decryptAnswerHistoryDoc,
  decryptApplicationDoc,
  decryptDiscoveredJobDoc,
  decryptDraftDoc,
  decryptInboundEmailDoc,
  decryptInterviewPrepDoc,
  decryptJobDoc,
  decryptMockSessionDoc,
  decryptDebriefDoc,
  decryptOfferDoc,
  decryptContactDoc,
  decryptCompanyResearchDoc,
  decryptProfileDoc,
  decryptResumeDoc,
  decryptSavedAnswerDoc,
  decryptSnapshotDoc,
  decryptSnippetDoc,
} from '../../services/fieldCrypto.js';
import {
  deleteEncryptedResumeFile,
  readEncryptedResumeFile,
  saveEncryptedResumeFile,
} from '../../services/encryptedStorage.js';
import { recordAuditLog } from '../../services/auditService.js';
import { triggerPanicLockdown } from '../../services/panicService.js';

const router = express.Router();
router.use(requireAuth);

const privacyModeSchema = z.object({
  privacyMode: z.boolean(),
});

const deleteAccountSchema = z.object({
  password: z.string().min(1, 'Password is required to delete your account'),
  confirmation: z.literal('DELETE MY ACCOUNT'),
});

router.patch(
  '/privacy-mode',
  validate({ body: privacyModeSchema }),
  asyncHandler(async (req, res) => {
    const user = await User.findByIdAndUpdate(
      req.user.id,
      { $set: { privacyMode: req.body.privacyMode } },
      { new: true }
    ).lean();

    await recordAuditLog({
      userId: req.user.id,
      action: 'PRIVACY_MODE_CHANGED',
      req,
      metadata: { privacyMode: req.body.privacyMode },
    });

    return sendSuccess(res, { privacyMode: Boolean(user.privacyMode) });
  })
);

router.get(
  '/audit-logs',
  asyncHandler(async (req, res) => {
    const logs = await AuditLog.find({ userId: req.user.id })
      .sort({ createdAt: -1 })
      .limit(100)
      .lean();

    return sendSuccess(res, { logs });
  })
);

/**
 * Rotate the user's DEK (and re-wrap with active master key version), re-encrypting all stored fields & files.
 */
router.post(
  '/rotate-key',
  asyncHandler(async (req, res) => {
    const user = await User.findById(req.user.id).select(
      '+dataKeyCiphertext +twoFactorSecretEncrypted +twoFactorPendingSecretEncrypted'
    );
    if (!user) throw ApiError.notFound('User not found.');

    const oldDek = req.userDek;
    const newDek = generateDataKey();

    const profile = await Profile.findOne({ userId: req.user.id });
    if (profile) {
      const encFields = [
        'emailEncrypted',
        'phoneEncrypted',
        'cityEncrypted',
        'stateEncrypted',
        'countryEncrypted',
        'pinEncrypted',
        'linkedinEncrypted',
        'githubEncrypted',
        'portfolioEncrypted',
        'currentCTCEncrypted',
        'expectedCTCEncrypted',
        'workAuthorizationEncrypted',
      ];
      for (const f of encFields) {
        if (profile[f]) profile[f] = rotateFieldCiphertext(profile[f], oldDek, newDek);
      }
      await profile.save();
    }

    const resumes = await Resume.find({ userId: req.user.id });
    for (const resume of resumes) {
      if (resume.originalFileNameEncrypted) {
        resume.originalFileNameEncrypted = rotateFieldCiphertext(
          resume.originalFileNameEncrypted,
          oldDek,
          newDek
        );
      }
      if (resume.rawTextEncrypted) {
        resume.rawTextEncrypted = rotateFieldCiphertext(resume.rawTextEncrypted, oldDek, newDek);
      }
      if (resume.structuredEncrypted) {
        resume.structuredEncrypted = rotateFieldCiphertext(
          resume.structuredEncrypted,
          oldDek,
          newDek
        );
      }
      if (resume.encryptedFileKey) {
        const plainFile = await readEncryptedResumeFile({
          storageKey: resume.encryptedFileKey,
          dekBuffer: oldDek,
        });
        const oldKey = resume.encryptedFileKey;
        const { storageKey } = await saveEncryptedResumeFile({
          buffer: plainFile,
          dekBuffer: newDek,
        });
        resume.encryptedFileKey = storageKey;
        await deleteEncryptedResumeFile(oldKey);
      }
      await resume.save();
    }

    const answers = await SavedAnswer.find({ userId: req.user.id });
    for (const ans of answers) {
      ans.keywordEncrypted = rotateFieldCiphertext(ans.keywordEncrypted, oldDek, newDek);
      if (ans.aliasesEncrypted) {
        ans.aliasesEncrypted = rotateFieldCiphertext(ans.aliasesEncrypted, oldDek, newDek);
      }
      ans.answerEncrypted = rotateFieldCiphertext(ans.answerEncrypted, oldDek, newDek);
      await ans.save();
    }

    const jobs = await Job.find({ userId: req.user.id });
    for (const job of jobs) {
      for (const f of ['linkEncrypted', 'locationEncrypted', 'jdTextEncrypted', 'notesEncrypted']) {
        if (job[f]) job[f] = rotateFieldCiphertext(job[f], oldDek, newDek);
      }
      await job.save();
    }

    const apps = await Application.find({ userId: req.user.id });
    for (const app of apps) {
      for (const entry of app.history) {
        if (entry.noteEncrypted) {
          entry.noteEncrypted = rotateFieldCiphertext(entry.noteEncrypted, oldDek, newDek);
        }
      }
      await app.save();
    }

    const snapshots = await JobSnapshot.find({ userId: req.user.id });
    for (const snap of snapshots) {
      if (snap.urlEncrypted) snap.urlEncrypted = rotateFieldCiphertext(snap.urlEncrypted, oldDek, newDek);
      if (snap.jdTextEncrypted) {
        snap.jdTextEncrypted = rotateFieldCiphertext(snap.jdTextEncrypted, oldDek, newDek);
      }
      await snap.save();
    }

    const drafts = await EmailDraft.find({ userId: req.user.id });
    for (const draft of drafts) {
      for (const f of ['recipientNameEncrypted', 'recipientEmailEncrypted', 'subjectEncrypted', 'bodyEncrypted']) {
        if (draft[f]) draft[f] = rotateFieldCiphertext(draft[f], oldDek, newDek);
      }
      await draft.save();
    }

    const snippets = await CoverLetterSnippet.find({ userId: req.user.id });
    for (const snip of snippets) {
      if (snip.contentEncrypted) {
        snip.contentEncrypted = rotateFieldCiphertext(snip.contentEncrypted, oldDek, newDek);
      }
      await snip.save();
    }

    const answerHistory = await AnswerHistory.find({ userId: req.user.id });
    for (const ah of answerHistory) {
      if (ah.questionEncrypted) {
        ah.questionEncrypted = rotateFieldCiphertext(ah.questionEncrypted, oldDek, newDek);
      }
      if (ah.answerEncrypted) {
        ah.answerEncrypted = rotateFieldCiphertext(ah.answerEncrypted, oldDek, newDek);
      }
      await ah.save();
    }

    const apiKeys = await ApiKeySecret.find({ userId: req.user.id });
    for (const ak of apiKeys) {
      if (ak.apiKeyEncrypted) {
        ak.apiKeyEncrypted = rotateFieldCiphertext(ak.apiKeyEncrypted, oldDek, newDek);
      }
      await ak.save();
    }

    const discoveredJobs = await DiscoveredJob.find({ userId: req.user.id });
    for (const dj of discoveredJobs) {
      for (const f of ['linkEncrypted', 'locationEncrypted', 'descriptionEncrypted']) {
        if (dj[f]) dj[f] = rotateFieldCiphertext(dj[f], oldDek, newDek);
      }
      await dj.save();
    }

    const userJobs = await UserJob.find({ userId: req.user.id });
    for (const uj of userJobs) {
      let dirty = false;
      for (const f of [
        'notesEncrypted',
        'snapshotEncrypted',
        'resumeNoteEncrypted',
        'appliedAnswersEncrypted',
        'contactNotesEncrypted',
      ]) {
        if (uj[f]) {
          uj[f] = rotateEnvelopeCiphertext(uj[f], oldDek, newDek);
          dirty = true;
        }
      }
      if (dirty) await uj.save();
    }

    const manualJobs = await ManualJob.find({ userId: req.user.id });
    for (const mj of manualJobs) {
      let dirty = false;
      for (const f of ['applyUrlEncrypted', 'descriptionEncrypted', 'notesEncrypted']) {
        if (mj[f]) {
          mj[f] = rotateEnvelopeCiphertext(mj[f], oldDek, newDek);
          dirty = true;
        }
      }
      if (dirty) await mj.save();
    }

    const fwdConfig = await ForwardingInboxConfig.findOne({ userId: req.user.id });
    if (fwdConfig?.addressLocalEncrypted) {
      fwdConfig.addressLocalEncrypted = rotateFieldCiphertext(
        fwdConfig.addressLocalEncrypted,
        oldDek,
        newDek
      );
      await fwdConfig.save();
    }

    const inboundEmails = await InboundEmailEvent.find({ userId: req.user.id });
    for (const ie of inboundEmails) {
      for (const f of ['fromAddressEncrypted', 'subjectEncrypted', 'bodyEncrypted']) {
        if (ie[f]) ie[f] = rotateFieldCiphertext(ie[f], oldDek, newDek);
      }
      await ie.save();
    }

    const prepKits = await InterviewPrep.find({ userId: req.user.id });
    for (const pk of prepKits) {
      if (pk.prepKitEncrypted) {
        pk.prepKitEncrypted = rotateFieldCiphertext(pk.prepKitEncrypted, oldDek, newDek);
      }
      await pk.save();
    }

    const mockSessions = await MockInterviewSession.find({ userId: req.user.id });
    for (const ms of mockSessions) {
      for (const f of ['transcriptEncrypted', 'feedbackEncrypted']) {
        if (ms[f]) ms[f] = rotateFieldCiphertext(ms[f], oldDek, newDek);
      }
      await ms.save();
    }

    const debriefs = await InterviewDebrief.find({ userId: req.user.id });
    for (const db of debriefs) {
      for (const f of [
        'interviewersEncrypted',
        'questionsAskedEncrypted',
        'wentWellEncrypted',
        'toImproveEncrypted',
        'notesEncrypted',
        'followUpDraftEncrypted',
      ]) {
        if (db[f]) db[f] = rotateFieldCiphertext(db[f], oldDek, newDek);
      }
      await db.save();
    }

    const offers = await Offer.find({ userId: req.user.id });
    for (const off of offers) {
      if (off.compensationEncrypted) {
        off.compensationEncrypted = rotateFieldCiphertext(off.compensationEncrypted, oldDek, newDek);
      }
      await off.save();
    }

    const contacts = await Contact.find({ userId: req.user.id });
    for (const c of contacts) {
      for (const f of [
        'nameEncrypted',
        'emailEncrypted',
        'phoneEncrypted',
        'linkedinUrlEncrypted',
        'notesEncrypted',
      ]) {
        if (c[f]) c[f] = rotateFieldCiphertext(c[f], oldDek, newDek);
      }
      await c.save();
    }

    const companyCards = await CompanyResearch.find({ userId: req.user.id });
    for (const cc of companyCards) {
      if (cc.cardEncrypted) {
        cc.cardEncrypted = rotateFieldCiphertext(cc.cardEncrypted, oldDek, newDek);
      }
      await cc.save();
    }

    const oauthTokens = await OAuthToken.find({ userId: req.user.id });
    for (const ot of oauthTokens) {
      if (ot.accessTokenEncrypted) {
        ot.accessTokenEncrypted = rotateFieldCiphertext(ot.accessTokenEncrypted, oldDek, newDek);
      }
      if (ot.refreshTokenEncrypted) {
        ot.refreshTokenEncrypted = rotateFieldCiphertext(ot.refreshTokenEncrypted, oldDek, newDek);
      }
      await ot.save();
    }

    const passkeys = await Passkey.find({ userId: req.user.id });
    for (const pk of passkeys) {
      if (pk.publicKeyEncrypted) {
        pk.publicKeyEncrypted = rotateFieldCiphertext(pk.publicKeyEncrypted, oldDek, newDek);
        await pk.save();
      }
    }

    const alertSettings = await AlertSettings.findOne({ userId: req.user.id });
    if (alertSettings?.webPushSubscriptionEncrypted) {
      alertSettings.webPushSubscriptionEncrypted = rotateFieldCiphertext(
        alertSettings.webPushSubscriptionEncrypted,
        oldDek,
        newDek
      );
      await alertSettings.save();
    }

    // Persist the rotated User DEK last so failed collection rotations cannot leave the account unreadable
    user.emailEncrypted = rotateFieldCiphertext(user.emailEncrypted, oldDek, newDek);
    if (user.twoFactorSecretEncrypted) {
      user.twoFactorSecretEncrypted = rotateFieldCiphertext(
        user.twoFactorSecretEncrypted,
        oldDek,
        newDek
      );
    }
    if (user.twoFactorPendingSecretEncrypted) {
      user.twoFactorPendingSecretEncrypted = rotateFieldCiphertext(
        user.twoFactorPendingSecretEncrypted,
        oldDek,
        newDek
      );
    }
    user.dataKeyCiphertext = encryptDataKey(newDek, env.masterKeys, env.activeMasterKeyVersion);
    user.dataKeyVersion = env.activeMasterKeyVersion;
    await user.save();

    await recordAuditLog({
      userId: req.user.id,
      action: 'DATA_KEY_ROTATED',
      req,
      metadata: { masterKeyVersion: env.activeMasterKeyVersion },
    });

    return sendSuccess(res, {
      rotated: true,
      dataKeyVersion: env.activeMasterKeyVersion,
    });
  })
);

router.get(
  '/export',
  asyncHandler(async (req, res) => {
    const format = req.query.format === 'xlsx' ? 'xlsx' : 'json';

    const [
      profileDoc,
      resumeDocs,
      answerDocs,
      answerHistoryDocs,
      jobDocs,
      appDocs,
      snapshotDocs,
      draftDocs,
      snippetDocs,
      dealbreakers,
      sourceDocs,
      discoveredDocs,
      inboundDocs,
      prepDocs,
      mockDocs,
      debriefDocs,
      offerDocs,
      contactDocs,
      researchDocs,
    ] = await Promise.all([
      Profile.findOne({ userId: req.user.id }).lean(),
      Resume.find({ userId: req.user.id }).lean(),
      SavedAnswer.find({ userId: req.user.id }).lean(),
      AnswerHistory.find({ userId: req.user.id }).lean(),
      Job.find({ userId: req.user.id }).lean(),
      Application.find({ userId: req.user.id }).lean(),
      JobSnapshot.find({ userId: req.user.id }).lean(),
      EmailDraft.find({ userId: req.user.id }).lean(),
      CoverLetterSnippet.find({ userId: req.user.id }).lean(),
      DealbreakerConfig.findOne({ userId: req.user.id }).lean(),
      Source.find({ userId: req.user.id }).lean(),
      DiscoveredJob.find({ userId: req.user.id }).lean(),
      InboundEmailEvent.find({ userId: req.user.id }).lean(),
      InterviewPrep.find({ userId: req.user.id }).lean(),
      MockInterviewSession.find({ userId: req.user.id }).lean(),
      InterviewDebrief.find({ userId: req.user.id }).lean(),
      Offer.find({ userId: req.user.id }).lean(),
      Contact.find({ userId: req.user.id }).lean(),
      CompanyResearch.find({ userId: req.user.id }).lean(),
    ]);

    const exportPayload = {
      exportedAt: new Date().toISOString(),
      account: {
        id: req.user.id,
        name: req.user.name,
        email: req.user.email,
        privacyMode: req.user.privacyMode,
      },
      profile: decryptProfileDoc(profileDoc, req.userDek),
      dealbreakers,
      resumes: resumeDocs.map((d) => decryptResumeDoc(d, req.userDek)),
      savedAnswers: answerDocs.map((d) => decryptSavedAnswerDoc(d, req.userDek)),
      answerHistory: answerHistoryDocs.map((d) => decryptAnswerHistoryDoc(d, req.userDek)),
      jobs: jobDocs.map((d) => decryptJobDoc(d, req.userDek)),
      applications: appDocs.map((d) => decryptApplicationDoc(d, req.userDek)),
      snapshots: snapshotDocs.map((d) => decryptSnapshotDoc(d, req.userDek)),
      drafts: draftDocs.map((d) => decryptDraftDoc(d, req.userDek)),
      snippets: snippetDocs.map((d) => decryptSnippetDoc(d, req.userDek)),
      sources: sourceDocs,
      discoveredJobs: discoveredDocs.map((d) => decryptDiscoveredJobDoc(d, req.userDek)),
      inboundEmails: inboundDocs.map((d) => decryptInboundEmailDoc(d, req.userDek)),
      interviewPreps: prepDocs.map((d) => decryptInterviewPrepDoc(d, req.userDek)),
      mockInterviews: mockDocs.map((d) => decryptMockSessionDoc(d, req.userDek)),
      interviewDebriefs: debriefDocs.map((d) => decryptDebriefDoc(d, req.userDek)),
      offers: offerDocs.map((d) => decryptOfferDoc(d, req.userDek)),
      contacts: contactDocs.map((d) => decryptContactDoc(d, req.userDek)),
      companyResearch: researchDocs.map((d) => decryptCompanyResearchDoc(d, req.userDek)),
    };

    await recordAuditLog({
      userId: req.user.id,
      action: 'DATA_EXPORTED',
      req,
      metadata: { format },
    });

    if (format === 'xlsx') {
      const workbook = new ExcelJS.Workbook();
      workbook.creator = 'JobPilot';
      workbook.created = new Date();

      const jobsSheet = workbook.addWorksheet('Jobs');
      jobsSheet.columns = [
        { header: 'Company', key: 'company', width: 24 },
        { header: 'Title', key: 'title', width: 28 },
        { header: 'Status', key: 'status', width: 14 },
        { header: 'Source', key: 'source', width: 16 },
        { header: 'Location', key: 'location', width: 20 },
        { header: 'Match Score', key: 'matchScore', width: 12 },
        { header: 'Follow-Up Date', key: 'followUpDate', width: 18 },
        { header: 'Link', key: 'link', width: 40 },
        { header: 'Notes', key: 'notes', width: 40 },
      ];
      for (const job of exportPayload.jobs) {
        jobsSheet.addRow({
          ...job,
          followUpDate: job.followUpDate ? new Date(job.followUpDate).toISOString().slice(0, 10) : '',
        });
      }

      const qaSheet = workbook.addWorksheet('Saved Q&A');
      qaSheet.columns = [
        { header: 'Keyword', key: 'keyword', width: 25 },
        { header: 'Category', key: 'category', width: 18 },
        { header: 'Aliases', key: 'aliases', width: 30 },
        { header: 'Answer', key: 'answer', width: 60 },
      ];
      for (const qa of exportPayload.savedAnswers) {
        qaSheet.addRow({
          ...qa,
          aliases: (qa.aliases || []).join(', '),
        });
      }

      const buffer = await workbook.xlsx.writeBuffer();
      res.setHeader(
        'Content-Type',
        'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
      );
      res.setHeader('Content-Disposition', 'attachment; filename="jobpilot-export.xlsx"');
      res.setHeader('Cache-Control', 'no-store');
      return res.send(Buffer.from(buffer));
    }

    res.setHeader('Content-Type', 'application/json');
    res.setHeader('Content-Disposition', 'attachment; filename="jobpilot-export.json"');
    res.setHeader('Cache-Control', 'no-store');
    return res.send(JSON.stringify(exportPayload, null, 2));
  })
);

router.post(
  '/export-encrypted',
  validate({
    body: z.object({
      passphrase: z.string().min(8, 'Passphrase must be at least 8 characters').max(128),
    }),
  }),
  asyncHandler(async (req, res) => {
    const archive = await exportEncryptedUserArchive({
      userId: req.user.id,
      userDek: req.userDek,
      passphrase: req.body.passphrase,
    });
    await recordAuditLog({
      userId: req.user.id,
      action: 'DATA_EXPORTED_ENCRYPTED',
      req,
      metadata: { format: 'encrypted-archive' },
    });
    res.setHeader('Content-Type', 'application/json');
    res.setHeader('Content-Disposition', 'attachment; filename="jobpilot-encrypted-backup.json"');
    res.setHeader('Cache-Control', 'no-store');
    return res.send(JSON.stringify(archive, null, 2));
  })
);

router.get(
  '/storage',
  asyncHandler(async (_req, res) => {
    const metrics = await getStorageMetrics();
    return sendSuccess(res, metrics);
  })
);

router.post(
  '/storage/prune',
  asyncHandler(async (_req, res) => {
    const pruned = await pruneStorageData();
    const metrics = await getStorageMetrics();
    return sendSuccess(res, { pruned, metrics });
  })
);

router.post(
  '/panic',
  asyncHandler(async (req, res) => {
    const result = await triggerPanicLockdown({
      userId: req.user.id,
      reason: 'panic_button',
      req,
    });
    clearSessionCookies(res);
    return sendSuccess(res, result);
  })
);

router.delete(
  '/',
  validate({ body: deleteAccountSchema }),
  asyncHandler(async (req, res) => {
    const user = await User.findById(req.user.id).select('+passwordHash');
    if (!user) throw ApiError.notFound('Account not found.');

    const valid = await user.comparePassword(req.body.password);
    if (!valid) {
      throw ApiError.unauthorized('Password is incorrect.');
    }

    const resumes = await Resume.find({ userId: req.user.id }).lean();
    for (const r of resumes) {
      if (r.encryptedFileKey) {
        await deleteEncryptedResumeFile(r.encryptedFileKey);
      }
    }

    await Promise.all([
      Session.deleteMany({ userId: req.user.id }),
      Profile.deleteMany({ userId: req.user.id }),
      Resume.deleteMany({ userId: req.user.id }),
      SavedAnswer.deleteMany({ userId: req.user.id }),
      Job.deleteMany({ userId: req.user.id }),
      Application.deleteMany({ userId: req.user.id }),
      AuditLog.deleteMany({ userId: req.user.id }),
      Passkey.deleteMany({ userId: req.user.id }),
      WebAuthnChallenge.deleteMany({ userId: req.user.id }),
      ExtensionToken.deleteMany({ userId: req.user.id }),
      OAuthToken.deleteMany({ userId: req.user.id }),
      ApiKeySecret.deleteMany({ userId: req.user.id }),
      AISpendingConfig.deleteMany({ userId: req.user.id }),
      AIUsageLog.deleteMany({ userId: req.user.id }),
      JobSnapshot.deleteMany({ userId: req.user.id }),
      EmailDraft.deleteMany({ userId: req.user.id }),
      CoverLetterSnippet.deleteMany({ userId: req.user.id }),
      AnswerHistory.deleteMany({ userId: req.user.id }),
      DealbreakerConfig.deleteMany({ userId: req.user.id }),
      Source.deleteMany({ userId: req.user.id }),
      DiscoveredJob.deleteMany({ userId: req.user.id }),
      UserJob.deleteMany({ userId: req.user.id }),
      ManualJob.deleteMany({ userId: req.user.id }),
      RoleProfile.deleteMany({ userId: req.user.id }),
      SavedSearch.deleteMany({ userId: req.user.id }),
      DiscoveryEvent.deleteMany({ userId: req.user.id }),
      AlertSettings.deleteMany({ userId: req.user.id }),
      ForwardingInboxConfig.deleteMany({ userId: req.user.id }),
      InboundEmailEvent.deleteMany({ userId: req.user.id }),
      TelegramLinkToken.deleteMany({ userId: req.user.id }),
      InterviewPrep.deleteMany({ userId: req.user.id }),
      MockInterviewSession.deleteMany({ userId: req.user.id }),
      InterviewDebrief.deleteMany({ userId: req.user.id }),
      Offer.deleteMany({ userId: req.user.id }),
      Contact.deleteMany({ userId: req.user.id }),
      CompanyResearch.deleteMany({ userId: req.user.id }),
      User.deleteOne({ _id: req.user.id }),
    ]);

    clearSessionCookies(res);
    return sendSuccess(res, { deleted: true });
  })
);

export default router;
