import {
  decryptField,
  decryptJsonField,
  encryptField,
  encryptJsonField,
} from '../utils/encryption.js';

export function encryptProfileFields(input, dek) {
  const out = {};
  const map = {
    email: 'emailEncrypted',
    phone: 'phoneEncrypted',
    city: 'cityEncrypted',
    state: 'stateEncrypted',
    country: 'countryEncrypted',
    pin: 'pinEncrypted',
    linkedin: 'linkedinEncrypted',
    github: 'githubEncrypted',
    portfolio: 'portfolioEncrypted',
    currentCTC: 'currentCTCEncrypted',
    expectedCTC: 'expectedCTCEncrypted',
    workAuthorization: 'workAuthorizationEncrypted',
  };

  for (const [plainKey, encKey] of Object.entries(map)) {
    if (input[plainKey] !== undefined) {
      out[encKey] = encryptField(input[plainKey], dek);
    }
  }
  return out;
}

export function decryptProfileDoc(doc, dek) {
  if (!doc) return null;
  return {
    _id: doc._id,
    userId: doc.userId,
    name: doc.name || '',
    email: decryptField(doc.emailEncrypted, dek),
    phone: decryptField(doc.phoneEncrypted, dek),
    city: decryptField(doc.cityEncrypted, dek),
    state: decryptField(doc.stateEncrypted, dek),
    country: decryptField(doc.countryEncrypted, dek),
    pin: decryptField(doc.pinEncrypted, dek),
    linkedin: decryptField(doc.linkedinEncrypted, dek),
    github: decryptField(doc.githubEncrypted, dek),
    portfolio: decryptField(doc.portfolioEncrypted, dek),
    currentCompany: doc.currentCompany || '',
    currentTitle: doc.currentTitle || '',
    totalExperience: doc.totalExperience ?? 0,
    noticePeriod: doc.noticePeriod || '',
    currentCTC: decryptField(doc.currentCTCEncrypted, dek),
    expectedCTC: decryptField(doc.expectedCTCEncrypted, dek),
    education: doc.education || '',
    college: doc.college || '',
    graduationYear: doc.graduationYear ?? null,
    skills: Array.isArray(doc.skills) ? doc.skills : [],
    willingToRelocate: Boolean(doc.willingToRelocate),
    workAuthorization: decryptField(doc.workAuthorizationEncrypted, dek),
    portfolioSlug: doc.portfolioSlug || '',
    portfolioPublished: Boolean(doc.portfolioPublished),
    portfolioTemplate: doc.portfolioTemplate || 'modern',
    createdAt: doc.createdAt,
    updatedAt: doc.updatedAt,
  };
}

export function encryptResumeFields({ originalFileName, rawText, structured }, dek) {
  const out = {};
  if (originalFileName !== undefined) {
    out.originalFileNameEncrypted = encryptField(originalFileName, dek);
  }
  if (rawText !== undefined) {
    out.rawTextEncrypted = encryptField(rawText, dek);
  }
  if (structured !== undefined) {
    out.structuredEncrypted = encryptJsonField(structured, dek);
  }
  return out;
}

export function decryptResumeDoc(doc, dek) {
  if (!doc) return null;
  return {
    _id: doc._id,
    userId: doc.userId,
    isMaster: Boolean(doc.isMaster),
    baseCategory: doc.baseCategory || 'General',
    title: doc.title,
    jobId: doc.jobId || null,
    originalFileName: decryptField(doc.originalFileNameEncrypted, dek),
    mimeType: doc.mimeType || '',
    hasEncryptedFile: Boolean(doc.encryptedFileKey),
    rawText: decryptField(doc.rawTextEncrypted, dek),
    structured: decryptJsonField(doc.structuredEncrypted, dek, null),
    tailorMeta: doc.tailorMeta || null,
    createdAt: doc.createdAt,
    updatedAt: doc.updatedAt,
  };
}

export function encryptJobFields(input, dek) {
  const out = {};
  if (input.link !== undefined) out.linkEncrypted = encryptField(input.link, dek);
  if (input.location !== undefined) out.locationEncrypted = encryptField(input.location, dek);
  if (input.jdText !== undefined) out.jdTextEncrypted = encryptField(input.jdText, dek);
  if (input.notes !== undefined) out.notesEncrypted = encryptField(input.notes, dek);
  return out;
}

export function decryptJobDoc(doc, dek, activityTimeline = undefined) {
  if (!doc) return null;
  const decrypted = {
    _id: doc._id,
    userId: doc.userId,
    company: doc.company,
    title: doc.title,
    link: decryptField(doc.linkEncrypted, dek),
    location: decryptField(doc.locationEncrypted, dek),
    jdText: decryptField(doc.jdTextEncrypted, dek),
    notes: decryptField(doc.notesEncrypted, dek),
    source: doc.source || 'Manual',
    status: doc.status,
    followUpDate: doc.followUpDate || null,
    matchScore: doc.matchScore ?? null,
    linkedResumeVersionId: doc.linkedResumeVersionId || null,
    emailStyleUsed: doc.emailStyleUsed || '',
    appliedAt: doc.appliedAt || null,
    order: doc.order ?? 0,
    createdAt: doc.createdAt,
    updatedAt: doc.updatedAt,
  };
  if (activityTimeline !== undefined) {
    decrypted.activityTimeline = activityTimeline;
  }
  return decrypted;
}

export function encryptHistoryNote(note, dek) {
  return encryptField(note || '', dek);
}

export function decryptApplicationHistory(history = [], dek) {
  return history.map((entry) => ({
    _id: entry._id,
    fromStatus: entry.fromStatus || null,
    toStatus: entry.toStatus,
    note: decryptField(entry.noteEncrypted, dek),
    source: entry.source || 'manual',
    changedAt: entry.changedAt,
  }));
}

export function decryptApplicationDoc(doc, dek) {
  if (!doc) return null;
  return {
    _id: doc._id,
    userId: doc.userId,
    jobId: doc.jobId,
    currentStatus: doc.currentStatus,
    history: decryptApplicationHistory(doc.history || [], dek),
    createdAt: doc.createdAt,
    updatedAt: doc.updatedAt,
  };
}

export function encryptSavedAnswerFields({ keyword, aliases, answer }, dek) {
  const out = {};
  if (keyword !== undefined) out.keywordEncrypted = encryptField(keyword, dek);
  if (aliases !== undefined) out.aliasesEncrypted = encryptJsonField(aliases, dek);
  if (answer !== undefined) out.answerEncrypted = encryptField(answer, dek);
  return out;
}

export function decryptSavedAnswerDoc(doc, dek) {
  if (!doc) return null;
  return {
    _id: doc._id,
    userId: doc.userId,
    keyword: decryptField(doc.keywordEncrypted, dek),
    aliases: decryptJsonField(doc.aliasesEncrypted, dek, []),
    answer: decryptField(doc.answerEncrypted, dek),
    category: doc.category || 'general',
    createdAt: doc.createdAt,
    updatedAt: doc.updatedAt,
  };
}
