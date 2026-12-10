import mongoose from 'mongoose';

export const PUBLIC_JOB_STATUSES = ['open', 'closed', 'unknown'];
export const REMOTE_TYPES = ['onsite', 'hybrid', 'remote', 'unknown'];
export const EMPLOYMENT_TYPES = [
  'full_time',
  'part_time',
  'contract',
  'internship',
  'temporary',
  'unknown',
];
export const SENIORITY_LEVELS = [
  'intern',
  'junior',
  'mid',
  'senior',
  'lead',
  'staff',
  'manager',
  'executive',
  'unknown',
];
export const SALARY_PERIODS = ['year', 'month', 'hour'];
export const QUALITY_FLAG_CODES = [
  'vague_jd',
  'buzzword_heavy',
  'missing_salary',
  'stale_repost',
  'high_experience_gap',
  'low_confidence_extraction',
  'missing_location',
  'unverified_domain',
];

const locationEntrySchema = new mongoose.Schema(
  {
    city: { type: String, trim: true, maxlength: 120, default: '' },
    state: { type: String, trim: true, maxlength: 120, default: '' },
    country: { type: String, trim: true, uppercase: true, maxlength: 4, default: '' },
    metroRegion: { type: String, trim: true, maxlength: 80, default: '' },
    remote: { type: Boolean, default: false },
  },
  { _id: false }
);

const sourceAttributionSchema = new mongoose.Schema(
  {
    name: { type: String, required: true, trim: true, maxlength: 80 },
    sourceJobId: { type: String, trim: true, maxlength: 200, default: '' },
    url: { type: String, trim: true, maxlength: 2000, default: '' },
    firstSeenAt: { type: Date, default: Date.now },
    lastSeenAt: { type: Date, default: Date.now },
    confidence: { type: Number, min: 0, max: 1, default: 0.9 },
    adapterVersion: { type: String, trim: true, maxlength: 40, default: '2.0.0' },
  },
  { _id: false }
);

const publicJobSchema = new mongoose.Schema(
  {
    fingerprint: {
      type: String,
      required: true,
      trim: true,
      maxlength: 128,
    },
    canonicalUrl: {
      type: String,
      trim: true,
      maxlength: 2000,
    },
    applyUrl: {
      type: String,
      trim: true,
      maxlength: 2000,
      default: '',
    },
    title: {
      type: String,
      required: true,
      trim: true,
      maxlength: 240,
    },
    normalizedTitle: {
      type: String,
      trim: true,
      lowercase: true,
      maxlength: 240,
      default: '',
    },
    company: {
      type: String,
      required: true,
      trim: true,
      maxlength: 180,
    },
    companyId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'Company',
      default: null,
    },
    companyDomain: {
      type: String,
      trim: true,
      lowercase: true,
      maxlength: 180,
      default: '',
    },
    locations: {
      type: [locationEntrySchema],
      default: [],
    },
    remoteType: {
      type: String,
      enum: REMOTE_TYPES,
      default: 'unknown',
    },
    salary: {
      min: { type: Number, min: 0, default: null },
      max: { type: Number, min: 0, default: null },
      currency: { type: String, trim: true, uppercase: true, maxlength: 8, default: null },
      period: {
        type: String,
        enum: [...SALARY_PERIODS, null],
        default: null,
      },
      isEstimate: { type: Boolean, default: false },
      rawText: { type: String, trim: true, maxlength: 240, default: '' },
    },
    employmentType: {
      type: String,
      enum: EMPLOYMENT_TYPES,
      default: 'unknown',
    },
    seniority: {
      type: String,
      enum: SENIORITY_LEVELS,
      default: 'unknown',
    },
    experience: {
      minYears: { type: Number, min: 0, max: 50, default: null },
      maxYears: { type: Number, min: 0, max: 60, default: null },
    },
    skills: {
      type: [String],
      default: [],
    },
    descriptionText: {
      type: String,
      maxlength: 50000,
      default: '',
    },
    descriptionHash: {
      type: String,
      trim: true,
      maxlength: 128,
      default: '',
    },
    postedAt: {
      type: Date,
      default: null,
    },
    validThrough: {
      type: Date,
      default: null,
    },
    firstSeenAt: {
      type: Date,
      default: Date.now,
    },
    lastSeenAt: {
      type: Date,
      default: Date.now,
    },
    closedAt: {
      type: Date,
      default: null,
    },
    missedRunCount: {
      type: Number,
      min: 0,
      default: 0,
    },
    status: {
      type: String,
      enum: PUBLIC_JOB_STATUSES,
      default: 'open',
    },
    sources: {
      type: [sourceAttributionSchema],
      default: [],
    },
    quality: {
      flags: {
        type: [{ type: String, enum: QUALITY_FLAG_CODES }],
        default: [],
      },
      ghostRisk: { type: Number, min: 0, max: 1, default: 0 },
      completeness: { type: Number, min: 0, max: 1, default: 0 },
    },
    eligibility: {
      regionsAllowed: { type: [String], default: [] },
      countriesAllowed: { type: [String], default: [] },
      countriesExcluded: { type: [String], default: [] },
      timezoneRange: {
        raw: { type: String, trim: true, maxlength: 80, default: '' },
        minOffsetHours: { type: Number, default: null },
        maxOffsetHours: { type: Number, default: null },
        explicitBand: { type: Boolean, default: false },
      },
      relocationOrVisa: {
        type: String,
        enum: ['none', 'not_sponsored', 'sponsorship_available', 'relocation_required', 'unknown'],
        default: 'unknown',
      },
      confidence: { type: String, enum: ['high', 'medium', 'low'], default: 'medium' },
      reasonPhrase: { type: String, trim: true, maxlength: 200, default: '' },
    },
    indiaMeta: {
      panIndia: { type: Boolean, default: false },
      multipleLocations: { type: Boolean, default: false },
      fresherFriendly: { type: Boolean, default: false },
      noticePreference: { type: String, trim: true, maxlength: 120, default: '' },
      relocationRequired: { type: Boolean, default: false },
      originalTitle: { type: String, trim: true, maxlength: 240, default: '' },
      states: { type: [String], default: [] },
    },
    govtDetails: {
      isGovernment: { type: Boolean, default: false },
      organization: { type: String, trim: true, maxlength: 180, default: '' },
      postName: { type: String, trim: true, maxlength: 240, default: '' },
      vacancies: { type: String, trim: true, maxlength: 80, default: '' },
      qualification: { type: String, trim: true, maxlength: 300, default: '' },
      ageLimit: { type: String, trim: true, maxlength: 120, default: '' },
      applicationStartDate: { type: Date, default: null },
      lastDate: { type: Date, default: null },
      fee: { type: String, trim: true, maxlength: 160, default: '' },
      officialNotificationUrl: { type: String, trim: true, maxlength: 1000, default: '' },
      officialApplyUrl: { type: String, trim: true, maxlength: 1000, default: '' },
    },
    scam: {
      isFlagged: { type: Boolean, default: false },
      riskScore: { type: Number, min: 0, max: 1, default: 0 },
      reasons: { type: [String], default: [] },
      reportedCount: { type: Number, min: 0, default: 0 },
    },
    embedding: {
      model: { type: String, trim: true, maxlength: 100 },
      dims: { type: Number, min: 0 },
      vector: { type: Buffer },
      contentHash: { type: String, trim: true, maxlength: 128 },
    },
    schemaVersion: {
      type: Number,
      default: 1,
      min: 1,
    },
  },
  {
    timestamps: true,
    strict: true,
    autoIndex: false,
  }
);

publicJobSchema.index({ fingerprint: 1 }, { unique: true });
publicJobSchema.index({ canonicalUrl: 1 }, { unique: true, sparse: true });
publicJobSchema.index({ status: 1, postedAt: -1 });
publicJobSchema.index({ normalizedTitle: 1, status: 1 });
publicJobSchema.index({ skills: 1 });
publicJobSchema.index({ 'locations.country': 1, 'locations.city': 1 });
publicJobSchema.index({ companyId: 1 });
publicJobSchema.index({ lastSeenAt: 1 });
publicJobSchema.index(
  { title: 'text', company: 'text', descriptionText: 'text' },
  { weights: { title: 10, company: 4, descriptionText: 1 }, name: 'jobs_text_search_idx' }
);

export const PublicJob = mongoose.model('PublicJob', publicJobSchema, 'jobs');
