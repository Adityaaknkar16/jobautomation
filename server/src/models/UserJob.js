import mongoose from 'mongoose';

export const USER_JOB_STATUSES = [
  'new',
  'saved',
  'applied',
  'interview',
  'offer',
  'rejected',
  'dismissed',
];
export const USER_JOB_VERDICTS = ['yes', 'maybe', 'no'];

export const encryptedEnvelopeSchema = new mongoose.Schema(
  {
    v: { type: String, required: true, trim: true, maxlength: 40 },
    iv: { type: String, required: true, trim: true, maxlength: 128 },
    tag: { type: String, required: true, trim: true, maxlength: 128 },
    ct: { type: String, required: true },
  },
  { _id: false }
);

const userJobEventSchema = new mongoose.Schema(
  {
    type: { type: String, required: true, trim: true, maxlength: 60 },
    at: { type: Date, required: true, default: Date.now },
    from: { type: String, trim: true, maxlength: 60, default: '' },
    to: { type: String, trim: true, maxlength: 60, default: '' },
    note: { type: String, trim: true, maxlength: 500, default: '' },
  },
  { _id: false }
);

const userJobSchema = new mongoose.Schema(
  {
    userId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      required: true,
    },
    jobId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'PublicJob',
      default: null,
    },
    manualJobId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'ManualJob',
      default: null,
    },
    trackerJobId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'Job',
      default: null,
    },
    status: {
      type: String,
      enum: USER_JOB_STATUSES,
      default: 'new',
    },
    statusUpdatedAt: {
      type: Date,
      default: Date.now,
    },
    followUpAt: {
      type: Date,
      default: null,
    },
    matchScore: {
      type: Number,
      min: 0,
      max: 100,
      default: 0,
    },
    verdict: {
      type: String,
      enum: USER_JOB_VERDICTS,
      default: 'maybe',
    },
    scoreBreakdown: {
      titleScore: { type: Number, default: 0 },
      skillsScore: { type: Number, default: 0 },
      experienceScore: { type: Number, default: 0 },
      locationScore: { type: Number, default: 0 },
      salaryScore: { type: Number, default: 0 },
      freshnessScore: { type: Number, default: 0 },
      semanticSimilarity: { type: Number, default: 0 },
    },
    whyMatched: { type: [String], default: [] },
    whatsMissing: { type: [String], default: [] },
    tags: { type: [String], default: [] },
    locationTier: { type: Number, min: 1, max: 4, default: 2 },
    preferredCityRank: { type: Number, min: 0, max: 999, default: 500 },
    eligibilityStatus: {
      type: String,
      enum: ['eligible', 'timezone_mismatch', 'excluded'],
      default: 'eligible',
    },
    eligibilityReason: { type: String, trim: true, maxlength: 240, default: '' },
    timezoneRequirement: { type: String, trim: true, maxlength: 120, default: '' },
    scamFlagged: { type: Boolean, default: false },
    scamUnhidden: { type: Boolean, default: false },
    fresherFriendly: { type: Boolean, default: false },
    isGovernment: { type: Boolean, default: false },
    hasSalary: { type: Boolean, default: false },
    seenAt: { type: Date, default: null },
    linkedResumeVersionId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'Resume',
      default: null,
    },

    // Encrypted sensitive per-user fields ({ v, iv, tag, ct })
    notesEncrypted: { type: encryptedEnvelopeSchema, default: null },
    snapshotEncrypted: { type: encryptedEnvelopeSchema, default: null },
    resumeNoteEncrypted: { type: encryptedEnvelopeSchema, default: null },
    appliedAnswersEncrypted: { type: encryptedEnvelopeSchema, default: null },
    contactNotesEncrypted: { type: encryptedEnvelopeSchema, default: null },

    events: {
      type: [userJobEventSchema],
      default: [],
      validate: [(arr) => !Array.isArray(arr) || arr.length <= 50, 'Events history capped at 50 entries'],
    },
    appliedAt: { type: Date, default: null },
    source: { type: String, trim: true, maxlength: 100, default: 'discovery' },
    dismissedHeavyPruned: { type: Boolean, default: false },
    schemaVersion: { type: Number, default: 1, min: 1 },
  },
  {
    timestamps: true,
    strict: true,
    autoIndex: false,
  }
);

userJobSchema.index(
  { userId: 1, jobId: 1 },
  { unique: true, partialFilterExpression: { jobId: { $type: 'objectId' } } }
);
userJobSchema.index({ userId: 1, status: 1, statusUpdatedAt: -1 });
userJobSchema.index({ userId: 1, matchScore: -1, _id: -1 });
userJobSchema.index({ userId: 1, status: 1, locationTier: 1, preferredCityRank: 1, matchScore: -1, _id: -1 });
userJobSchema.index(
  { userId: 1, followUpAt: 1 },
  { partialFilterExpression: { followUpAt: { $type: 'date' } } }
);

export const UserJob = mongoose.model('UserJob', userJobSchema, 'user_jobs');
