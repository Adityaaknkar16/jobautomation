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
    isFresher: Boolean(doc.isFresher),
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
    isBaseVersion: Boolean(doc.isBaseVersion),
    baseCategory: doc.baseCategory || 'General',
    templateStyle: doc.templateStyle || 'classic',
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
    postedDate: doc.postedDate || null,
    salaryRangeText: doc.salaryRangeText || '',
    canonicalUrlHash: doc.canonicalUrlHash || '',
    jdFingerprint: doc.jdFingerprint || '',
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

export function encryptSnapshotFields({ url, jdText }, dek) {
  return {
    urlEncrypted: encryptField(url || '', dek),
    jdTextEncrypted: encryptField(jdText || '', dek),
  };
}

export function decryptSnapshotDoc(doc, dek) {
  if (!doc) return null;
  return {
    _id: doc._id,
    userId: doc.userId,
    jobId: doc.jobId,
    trigger: doc.trigger,
    company: doc.company,
    title: doc.title,
    url: decryptField(doc.urlEncrypted, dek),
    canonicalUrlHash: doc.canonicalUrlHash || '',
    jdText: decryptField(doc.jdTextEncrypted, dek),
    jdFingerprint: doc.jdFingerprint || '',
    postedDate: doc.postedDate || null,
    retrievedAt: doc.retrievedAt,
    createdAt: doc.createdAt,
  };
}

export function encryptDraftFields(input, dek) {
  const out = {};
  if (input.recipientName !== undefined) {
    out.recipientNameEncrypted = encryptField(input.recipientName, dek);
  }
  if (input.recipientEmail !== undefined) {
    out.recipientEmailEncrypted = encryptField(input.recipientEmail, dek);
  }
  if (input.subject !== undefined) {
    out.subjectEncrypted = encryptField(input.subject, dek);
  }
  if (input.body !== undefined) {
    out.bodyEncrypted = encryptField(input.body, dek);
  }
  return out;
}

export function decryptDraftDoc(doc, dek) {
  if (!doc) return null;
  return {
    _id: doc._id,
    userId: doc.userId,
    jobId: doc.jobId || null,
    kind: doc.kind,
    style: doc.style || 'concise',
    language: doc.language || 'en',
    recipientName: decryptField(doc.recipientNameEncrypted, dek),
    recipientEmail: decryptField(doc.recipientEmailEncrypted, dek),
    subject: decryptField(doc.subjectEncrypted, dek),
    body: decryptField(doc.bodyEncrypted, dek),
    status: doc.status || 'draft',
    provider: doc.provider || '',
    model: doc.model || '',
    createdAt: doc.createdAt,
    updatedAt: doc.updatedAt,
  };
}

export function encryptSnippetFields({ content }, dek) {
  return content !== undefined ? { contentEncrypted: encryptField(content, dek) } : {};
}

export function decryptSnippetDoc(doc, dek) {
  if (!doc) return null;
  return {
    _id: doc._id,
    userId: doc.userId,
    title: doc.title,
    tags: Array.isArray(doc.tags) ? doc.tags : [],
    content: decryptField(doc.contentEncrypted, dek),
    usageCount: doc.usageCount || 0,
    createdAt: doc.createdAt,
    updatedAt: doc.updatedAt,
  };
}

export function encryptAnswerHistoryFields({ question, answer }, dek) {
  const out = {};
  if (question !== undefined) out.questionEncrypted = encryptField(question, dek);
  if (answer !== undefined) out.answerEncrypted = encryptField(answer, dek);
  return out;
}

export function decryptAnswerHistoryDoc(doc, dek) {
  if (!doc) return null;
  return {
    _id: doc._id,
    userId: doc.userId,
    question: decryptField(doc.questionEncrypted, dek),
    answer: decryptField(doc.answerEncrypted, dek),
    conceptKey: doc.conceptKey || 'general',
    company: doc.company || '',
    jobId: doc.jobId || null,
    source: doc.source || 'manual',
    answeredAt: doc.answeredAt,
  };
}

export function encryptDiscoveredJobFields({ link, location, description }, dek) {
  return {
    linkEncrypted: encryptField(link || '', dek),
    locationEncrypted: encryptField(location || '', dek),
    descriptionEncrypted: encryptField(description || '', dek),
  };
}

const INDIA_LOCATION_REGEX =
  /\b(india|bengaluru|bangalore|pune|mumbai|hyderabad|chennai|delhi|new delhi|ncr|noida|gurugram|gurgaon|kolkata|ahmedabad|jaipur|kochi|indore|chandigarh|coimbatore|nagpur|surat|thiruvananthapuram|trivandrum|bhubaneswar)\b/i;
const INTERNSHIP_REGEX =
  /\b(intern(?:ship)?|trainee|apprentice|co-?op|summer analyst|student trainee)\b/i;
const WORLDWIDE_REGEX =
  /\b(worldwide|anywhere|global remote|work from anywhere|remote\s*\(global\)|remote\s*-\s*anywhere|all countries)\b/i;

export function inferDiscoveredJobTaxonomy({
  title = '',
  location = '',
  description = '',
  commitment = '',
  employmentType = '',
  workplaceType = '',
} = {}) {
  const titleAndType = `${title} ${commitment} ${employmentType}`;
  let jobType = 'full_time';
  if (INTERNSHIP_REGEX.test(titleAndType)) {
    jobType = 'internship';
  } else if (/\b(contract|freelance|part[\s-]?time)\b/i.test(titleAndType)) {
    jobType = 'contract';
  }

  const wpLower = String(workplaceType || '').toLowerCase();
  const primaryModeBlob = `${location} ${title}`;
  let workMode = 'unknown';

  if (wpLower.includes('hybrid') || /\bhybrid\b/i.test(primaryModeBlob)) {
    workMode = 'hybrid';
  } else if (
    wpLower.includes('on-site') ||
    wpLower.includes('onsite') ||
    /\b(on[-\s]?site|in[-\s]?office|wfo|work from office|in-person)\b/i.test(primaryModeBlob)
  ) {
    workMode = 'wfo';
  } else if (
    wpLower.includes('remote') ||
    /\b(remote|work from home|wfh|distributed|anywhere|worldwide)\b/i.test(primaryModeBlob)
  ) {
    workMode = 'remote';
  } else {
    const descHead = String(description || '').slice(0, 500);
    if (/\bhybrid\b/i.test(descHead)) {
      workMode = 'hybrid';
    } else if (
      /\b(on[-\s]?site|in[-\s]?office|wfo|work from office|in-person|no[-\s]+remote|not\s+remote)\b/i.test(
        descHead
      )
    ) {
      workMode = 'wfo';
    } else if (/\b(remote|work from home|wfh|work from anywhere)\b/i.test(descHead)) {
      workMode = 'remote';
    } else if (String(location || '').trim()) {
      workMode = 'wfo';
    }
  }

  const locBlob = `${location} ${title}`;
  const fallbackGeo = !String(location || '').trim() ? String(description).slice(0, 300) : '';
  let region = 'other_countries';
  if (INDIA_LOCATION_REGEX.test(locBlob) || (fallbackGeo && INDIA_LOCATION_REGEX.test(fallbackGeo))) {
    region = 'india';
  } else if (
    WORLDWIDE_REGEX.test(locBlob) ||
    (workMode === 'remote' && (!String(location || '').trim() || /^remote$/i.test(String(location).trim())))
  ) {
    region = 'worldwide';
  }

  return { workMode, jobType, region };
}

export function decryptDiscoveredJobDoc(doc, dek) {
  if (!doc) return null;
  const link = decryptField(doc.linkEncrypted, dek);
  const applyUrl = doc.applyUrlEncrypted ? decryptField(doc.applyUrlEncrypted, dek) : link;
  const location = decryptField(doc.locationEncrypted, dek);
  const description = decryptField(doc.descriptionEncrypted, dek);
  const descriptionHtmlSanitized = doc.descriptionHtmlEncrypted
    ? decryptField(doc.descriptionHtmlEncrypted, dek)
    : '';
  const inferred = inferDiscoveredJobTaxonomy({
    title: doc.title,
    location,
    description,
  });

  return {
    _id: doc._id,
    userId: doc.userId,
    sourceId: doc.sourceId,
    platform: doc.platform,
    company: doc.company,
    companyDomain: doc.companyDomain || '',
    title: doc.title,
    normalizedTitle: doc.normalizedTitle || '',
    canonicalUrl: doc.canonicalUrl || link,
    canonicalUrlHash: doc.canonicalUrlHash,
    jdFingerprint: doc.jdFingerprint || '',
    link: applyUrl || link,
    applyUrl: applyUrl || link,
    location,
    locations: Array.isArray(doc.locations) && doc.locations.length > 0 ? doc.locations : (location ? [location] : []),
    description,
    descriptionText: description,
    descriptionHtmlSanitized,
    remoteType: doc.remoteType || (inferred.workMode === 'wfo' ? 'onsite' : inferred.workMode),
    country: doc.country || '',
    salaryMin: doc.salaryMin ?? null,
    salaryMax: doc.salaryMax ?? null,
    currency: doc.currency || null,
    salaryPeriod: doc.salaryPeriod || null,
    salaryRangeText: doc.salaryRangeText || '',
    employmentType: doc.employmentType || null,
    seniority: doc.seniority || null,
    experienceMin: doc.experienceMin ?? null,
    experienceMax: doc.experienceMax ?? null,
    skills: Array.isArray(doc.skills) ? doc.skills : [],
    sources: Array.isArray(doc.sources) ? doc.sources : [],
    workMode: doc.workMode && doc.workMode !== 'unknown' ? doc.workMode : inferred.workMode,
    jobType: doc.jobType || inferred.jobType,
    region: doc.region || inferred.region,
    postedDate: doc.postedDate || null,
    postedAt: doc.postedDate || null,
    validThrough: doc.validThrough || null,
    firstSeenAt: doc.firstSeenAt || doc.discoveredAt || null,
    lastSeenAt: doc.lastSeenAt || doc.discoveredAt || null,
    lifecycleStatus: doc.lifecycleStatus || 'open',
    confidence: doc.confidence || 'high',
    matchScore: doc.matchScore ?? 0,
    scoreBreakdown: doc.scoreBreakdown || null,
    whyMatched: Array.isArray(doc.whyMatched) ? doc.whyMatched : [],
    whatsMissing: Array.isArray(doc.whatsMissing) ? doc.whatsMissing : [],
    diffHistory: Array.isArray(doc.diffHistory) ? doc.diffHistory : [],
    verdict: doc.verdict || 'Maybe',
    verdictReasons: Array.isArray(doc.verdictReasons) ? doc.verdictReasons : [],
    qualityFlags: Array.isArray(doc.qualityFlags) ? doc.qualityFlags : [],
    repostCount: doc.repostCount || 1,
    status: doc.status,
    savedJobId: doc.savedJobId || null,
    discoveredAt: doc.discoveredAt,
    createdAt: doc.createdAt,
  };
}

export function encryptInboundEmailFields({ fromAddress, subject, body }, dek) {
  return {
    fromAddressEncrypted: encryptField(fromAddress || '', dek),
    subjectEncrypted: encryptField(subject || '', dek),
    bodyEncrypted: encryptField(body || '', dek),
  };
}

export function decryptInboundEmailDoc(doc, dek) {
  if (!doc) return null;
  return {
    _id: doc._id,
    userId: doc.userId,
    messageId: doc.messageId,
    fromAddress: decryptField(doc.fromAddressEncrypted, dek),
    subject: decryptField(doc.subjectEncrypted, dek),
    body: decryptField(doc.bodyEncrypted, dek),
    matchedJobId: doc.matchedJobId || null,
    matchedCompany: doc.matchedCompany || '',
    suggestedStatus: doc.suggestedStatus || null,
    matchConfidence: doc.matchConfidence || 0,
    reviewState: doc.reviewState,
    receivedAt: doc.receivedAt,
    createdAt: doc.createdAt,
  };
}

// --- Phase 5: Interview Prep, Mock Interviews, Debriefs & Offers ---

export function encryptInterviewPrepFields(prepKitObj, dek) {
  return {
    prepKitEncrypted: encryptJsonField(prepKitObj || {}, dek),
  };
}

export function decryptInterviewPrepDoc(doc, dek) {
  if (!doc) return null;
  return {
    _id: doc._id,
    userId: doc.userId,
    jobId: doc.jobId || null,
    company: doc.company,
    role: doc.role,
    roundType: doc.roundType,
    provider: doc.provider || 'local',
    model: doc.model || 'deterministic',
    prepKit: decryptJsonField(doc.prepKitEncrypted, dek, {}),
    createdAt: doc.createdAt,
    updatedAt: doc.updatedAt,
  };
}

export function encryptMockSessionFields({ transcript, feedback }, dek) {
  const out = {};
  if (transcript !== undefined) {
    out.transcriptEncrypted = encryptJsonField(transcript || [], dek);
  }
  if (feedback !== undefined) {
    out.feedbackEncrypted = feedback ? encryptJsonField(feedback, dek) : '';
  }
  return out;
}

export function decryptMockSessionDoc(doc, dek) {
  if (!doc) return null;
  return {
    _id: doc._id,
    userId: doc.userId,
    jobId: doc.jobId || null,
    company: doc.company,
    role: doc.role,
    roundType: doc.roundType,
    difficulty: doc.difficulty,
    status: doc.status,
    overallScore: doc.overallScore ?? null,
    transcript: decryptJsonField(doc.transcriptEncrypted, dek, []),
    feedback: doc.feedbackEncrypted ? decryptJsonField(doc.feedbackEncrypted, dek, null) : null,
    provider: doc.provider || '',
    model: doc.model || '',
    createdAt: doc.createdAt,
    updatedAt: doc.updatedAt,
  };
}

export function encryptDebriefFields(
  { interviewers, questionsAsked, wentWell, toImprove, notes, followUpDraft },
  dek
) {
  const out = {};
  if (interviewers !== undefined) out.interviewersEncrypted = encryptJsonField(interviewers || [], dek);
  if (questionsAsked !== undefined) {
    out.questionsAskedEncrypted = encryptJsonField(questionsAsked || [], dek);
  }
  if (wentWell !== undefined) out.wentWellEncrypted = encryptField(wentWell || '', dek);
  if (toImprove !== undefined) out.toImproveEncrypted = encryptField(toImprove || '', dek);
  if (notes !== undefined) out.notesEncrypted = encryptField(notes || '', dek);
  if (followUpDraft !== undefined) {
    out.followUpDraftEncrypted = encryptField(followUpDraft || '', dek);
  }
  return out;
}

export function decryptDebriefDoc(doc, dek) {
  if (!doc) return null;
  return {
    _id: doc._id,
    userId: doc.userId,
    jobId: doc.jobId || null,
    company: doc.company,
    role: doc.role,
    roundName: doc.roundName || '',
    interviewDate: doc.interviewDate,
    outcome: doc.outcome || 'pending',
    confidenceRating: doc.confidenceRating ?? 3,
    interviewers: decryptJsonField(doc.interviewersEncrypted, dek, []),
    questionsAsked: decryptJsonField(doc.questionsAskedEncrypted, dek, []),
    wentWell: decryptField(doc.wentWellEncrypted, dek),
    toImprove: decryptField(doc.toImproveEncrypted, dek),
    notes: decryptField(doc.notesEncrypted, dek),
    followUpDraft: decryptField(doc.followUpDraftEncrypted, dek),
    createdAt: doc.createdAt,
    updatedAt: doc.updatedAt,
  };
}

export function encryptOfferFields(compensationObj, dek) {
  return {
    compensationEncrypted: encryptJsonField(compensationObj || {}, dek),
  };
}

export function decryptOfferDoc(doc, dek) {
  if (!doc) return null;
  return {
    _id: doc._id,
    userId: doc.userId,
    jobId: doc.jobId || null,
    company: doc.company,
    role: doc.role,
    location: doc.location || '',
    remotePolicy: doc.remotePolicy || 'hybrid',
    currency: doc.currency || 'INR',
    status: doc.status || 'evaluating',
    decisionDeadline: doc.decisionDeadline || null,
    compensation: decryptJsonField(doc.compensationEncrypted, dek, {}),
    createdAt: doc.createdAt,
    updatedAt: doc.updatedAt,
  };
}

// --- Phase 6 & 7: Networking Contacts & Company Research Cards ---

export function encryptContactFields({ name, email, phone, linkedinUrl, notes }, dek) {
  const out = {};
  if (name !== undefined) out.nameEncrypted = encryptField(name || '', dek);
  if (email !== undefined) out.emailEncrypted = encryptField(email || '', dek);
  if (phone !== undefined) out.phoneEncrypted = encryptField(phone || '', dek);
  if (linkedinUrl !== undefined) out.linkedinUrlEncrypted = encryptField(linkedinUrl || '', dek);
  if (notes !== undefined) out.notesEncrypted = encryptField(notes || '', dek);
  return out;
}

export function decryptContactDoc(doc, dek) {
  if (!doc) return null;
  return {
    _id: doc._id,
    userId: doc.userId,
    company: doc.company,
    role: doc.role || '',
    relationship: doc.relationship || 'recruiter',
    referralStatus: doc.referralStatus || 'none',
    outreachStatus: doc.outreachStatus || 'not_contacted',
    linkedJobIds: Array.isArray(doc.linkedJobIds) ? doc.linkedJobIds : [],
    lastContactedAt: doc.lastContactedAt || null,
    nextFollowUpAt: doc.nextFollowUpAt || null,
    followUpIntervalDays: doc.followUpIntervalDays ?? 7,
    name: decryptField(doc.nameEncrypted, dek),
    email: decryptField(doc.emailEncrypted, dek),
    phone: decryptField(doc.phoneEncrypted, dek),
    linkedinUrl: decryptField(doc.linkedinUrlEncrypted, dek),
    notes: decryptField(doc.notesEncrypted, dek),
    createdAt: doc.createdAt,
    updatedAt: doc.updatedAt,
  };
}

export function encryptCompanyResearchFields(cardObj, dek) {
  return {
    cardEncrypted: encryptJsonField(cardObj || {}, dek),
  };
}

export function decryptCompanyResearchDoc(doc, dek) {
  if (!doc) return null;
  return {
    _id: doc._id,
    userId: doc.userId,
    jobId: doc.jobId || null,
    company: doc.company,
    role: doc.role || '',
    provider: doc.provider || 'local',
    model: doc.model || 'deterministic',
    card: decryptJsonField(doc.cardEncrypted, dek, {}),
    createdAt: doc.createdAt,
    updatedAt: doc.updatedAt,
  };
}
