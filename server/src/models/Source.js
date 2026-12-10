import mongoose from 'mongoose';

export const SOURCE_PLATFORMS = [
  'greenhouse',
  'lever',
  'ashby',
  'workable',
  'smartrecruiters',
  'recruitee',
  'teamtailor',
  'personio',
  'government',
  'career_page',
  'sitemap',
  'rss',
  'adzuna',
  'jooble',
  'remoteok',
  'remotive',
  'weworkremotely',
  'hn_hiring',
  'arbeitnow',
  'jobicy',
  'themuse',
  'himalayas',
  'workingnomads',
];

const sourceSchema = new mongoose.Schema(
  {
    userId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      required: true,
      index: true,
    },
    name: {
      type: String,
      required: true,
      trim: true,
      maxlength: 120,
    },
    platform: {
      type: String,
      enum: SOURCE_PLATFORMS,
      required: true,
    },
    companyIdentifier: {
      type: String,
      trim: true,
      default: '',
    },
    origin: {
      type: String,
      enum: ['manual', 'seed', 'discovered'],
      default: 'manual',
    },
    discoveryQuery: {
      type: String,
      trim: true,
      default: '',
    },
    keywords: {
      type: [String],
      default: [],
    },
    locations: {
      type: [String],
      default: [],
    },
    schedule: {
      type: String,
      enum: ['manual', 'hourly', 'every_6h', 'daily'],
      default: 'daily',
    },
    enabled: {
      type: Boolean,
      default: true,
    },
    captureRawPayloads: {
      type: Boolean,
      default: false,
    },
    consecutiveFailures: { type: Number, default: 0 },
    disabledReason: { type: String, default: '' },
    autoDisabledAt: { type: Date, default: null },
    lastErrorReason: { type: String, default: '' },
    lastRunAt: { type: Date, default: null },
    lastRunStatus: {
      type: String,
      enum: ['idle', 'success', 'error', 'disabled'],
      default: 'idle',
    },
    lastRunMessage: { type: String, default: '' },
    lastFetchedCount: { type: Number, default: 0 },
    lastStoredCount: { type: Number, default: 0 },
    lastUpdatedCount: { type: Number, default: 0 },
    lastClosedCount: { type: Number, default: 0 },
    lastDurationMs: { type: Number, default: 0 },
  },
  { timestamps: true }
);

sourceSchema.index({ userId: 1, platform: 1, companyIdentifier: 1 });

export const Source = mongoose.model('Source', sourceSchema);
