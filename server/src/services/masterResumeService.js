import { Resume } from '../models/Resume.js';
import { extractTextFromResumeBuffer, parseResumeSections } from './resumeParser.js';
import { decryptResumeDoc, encryptResumeFields } from './fieldCrypto.js';
import { deleteEncryptedResumeFile, saveEncryptedResumeFile } from './encryptedStorage.js';
import { recordAuditLog } from './auditService.js';
import { rescoreInboxForUser } from './jobDiscovery.js';

/**
 * Extract, encrypt with user DEK, store/update Master Resume, clean up old file, and audit.
 */
export async function saveUploadedMasterResume({
  userId,
  userDek,
  file,
  title = 'Master Resume',
  req = null,
}) {
  const { text: rawText, fileType, hyperlinks } = await extractTextFromResumeBuffer({
    buffer: file.buffer,
    originalName: file.originalname,
    mimeType: file.mimetype,
  });

  const structured = parseResumeSections(rawText, { hyperlinks });
  const existing = await Resume.findOne({ userId, isMaster: true });
  const oldFileKey = existing?.encryptedFileKey || '';

  const { storageKey } = await saveEncryptedResumeFile({
    buffer: file.buffer,
    dekBuffer: userDek,
  });

  const mimeType =
    fileType === 'pdf'
      ? 'application/pdf'
      : 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';

  const encryptedFields = encryptResumeFields(
    {
      originalFileName: file.originalname,
      rawText,
      structured,
    },
    userDek
  );

  const saved = await Resume.findOneAndUpdate(
    { userId, isMaster: true },
    {
      $set: {
        userId,
        isMaster: true,
        isBaseVersion: true,
        title: title?.trim() || 'Master Resume',
        mimeType,
        encryptedFileKey: storageKey,
        ...encryptedFields,
      },
    },
    { new: true, upsert: true, runValidators: true }
  ).lean();

  if (oldFileKey && oldFileKey !== storageKey) {
    await deleteEncryptedResumeFile(oldFileKey);
  }

  await recordAuditLog({
    userId,
    action: 'RESUME_UPLOADED',
    req,
    metadata: { resumeId: String(saved._id), fileType },
  });

  const inboxRescored = await rescoreInboxForUser({ userId, userDek }).catch(() => ({
    updatedCount: 0,
  }));

  return {
    resume: decryptResumeDoc(saved, userDek),
    rawText,
    fileType,
    hyperlinks,
    inboxRescored,
  };
}
