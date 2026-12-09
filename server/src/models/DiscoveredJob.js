import mongoose from 'mongoose';

const qualityFlagSchema = new mongoose.Schema(
  {
    code: { type: String, required: true },
    severity: { type: String, enum: ['low', 'medium', 'high'], default: 'medium' },
    label: { type: String, required: true },
    reason: { type: String, required: true },
  },
  { _id: false }
);

const discoveredJobSchema = new mongoose.Schema(
  {
    userId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      required: true,
      index: true,
    },
    sourceId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'Source',
      required: true,
      index: true,
    },
    platform: { type: String, required: true },
    company: { type: String, required: true, trim: true },
    title: { type: String, required: true, trim: true },
    canonicalUrlHash: { type: String, required: true, index: true },
    jdFingerprint: { type: String, default: '', index: true },

    // Encrypted fields (AES-256-GCM with user DEK)
    linkEncrypted: { type: String, required: true },
    applyUrlEncrypted: { type: String, default: '' },
    locationEncrypted: { type: String, default: '' },
    descriptionEncrypted: { type: String, default: '' },
    descriptionHtmlEncrypted: { type: String, default: '' },

    normalizedTitle: { type: String, trim: true, default: '', index: true },
    companyDomain: { type: String, trim: true, default: '' },
    locations: { type: [String], default: [] },
    remoteType: {
      type: String,
      enum: ['onsite', 'hybrid', 'remote', 'unknown'],
      default: 'unknown',
    },
    country: { type: String, trim: true, default: '' },
    salaryMin: { type: Number, default: null },
    salaryMax: { type: Number, default: null },
    currency: { type: String, trim: true, default: null },
    salaryPeriod: {
      type: String,
      enum: ['year', 'month', 'hour', null],
      default: null,
    },
    salaryRangeText: { type: String, trim: true, default: '' },
    employmentType: { type: String, trim: true, default: null },
    seniority: { type: String, trim: true, default: null },
    experienceMin: { type: Number, default: null },
    experienceMax: { type: Number, default: null },
    skills: { type: [String], default: [] },

    sourceJobId: { type: String, trim: true, default: '' },
    canonicalUrl: { type: String, trim: true, default: '' },
    dedupeKey: { type: String, trim: true, default: '', index: true },
    shingleHash: { type: String, trim: true, default: '', index: true },
    shingles: { type: [String], default: [] },
    rawHash: { type: String, trim: true, default: '' },

    sources: {
      type: [
        new mongoose.Schema(
          {
            source: { type: String, required: true },
            sourceJobId: { type: String, default: '' },
            applyUrl: { type: String, default: '' },
            discoveredAt: { type: Date, default: Date.now },
          },
          { _id: false }
        ),
      ],
      default: [],
    },

    postedDate: { type: Date, default: null },
    validThrough: { type: Date, default: null },
    firstSeenAt: { type: Date, default: Date.now },
    lastSeenAt: { type: Date, default: Date.now },
    missedRunCount: { type: Number, default: 0 },
    lifecycleStatus: {
      type: String,
      enum: ['open', 'closed'],
      default: 'open',
      index: true,
    },
    confidence: {
      type: String,
      enum: ['high', 'medium', 'low'],
      default: 'high',
    },

    workMode: {
      type: String,
      enum: ['remote', 'wfo', 'hybrid', 'unknown'],
      default: 'unknown',
      index: true,
    },
    jobType: {
      type: String,
      enum: ['full_time', 'internship', 'contract'],
      default: 'full_time',
      index: true,
    },
    region: {
      type: String,
      enum: ['india', 'worldwide', 'other_countries'],
      default: 'other_countries',
      index: true,
    },
    matchScore: { type: Number, min: 0, max: 100, default: 0 },
    scoringVersion: { type: Number, default: 1 },
    scoreBreakdown: {
      title: { type: Number, default: 0 },
      skills: { type: Number, default: 0 },
      experience: { type: Number, default: 0 },
      location: { type: Number, default: 0 },
      salary: { type: Number, default: 0 },
      freshness: { type: Number, default: 0 },
      semanticSimilarity: { type: Number, default: 0 },
    },
    whyMatched: { type: [String], default: [] },
    whatsMissing: { type: [String], default: [] },
    diffHistory: {
      type: [
        new mongoose.Schema(
          {
            changedAt: { type: Date, default: Date.now },
            changes: { type: [String], default: [] },
          },
          { _id: false }
        ),
      ],
      default: [],
    },
    verdict: { type: String, enum: ['Yes', 'Maybe', 'No'], default: 'Maybe' },
    verdictReasons: { type: [String], default: [] },
    qualityFlags: { type: [qualityFlagSchema], default: [] },
    repostCount: { type: Number, default: 1 },
    status: {
      type: String,
      enum: ['new', 'saved', 'dismissed'],
      default: 'new',
      index: true,
    },
    savedJobId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'Job',
      default: null,
    },
    discoveredAt: { type: Date, default: Date.now },
  },
  { timestamps: true }
);

discoveredJobSchema.index({ userId: 1, canonicalUrlHash: 1 }, { unique: true });
discoveredJobSchema.index({ userId: 1, dedupeKey: 1 });
discoveredJobSchema.index({ userId: 1, shingleHash: 1 });
discoveredJobSchema.index({ userId: 1, status: 1, lifecycleStatus: 1, matchScore: -1 });
discoveredJobSchema.index({ userId: 1, status: 1, region: 1, jobType: 1, workMode: 1 });

export const DiscoveredJob = mongoose.model('DiscoveredJob', discoveredJobSchema);
