import mongoose from 'mongoose';

export const SOURCE_REGISTRY_METHODS = ['api', 'feed', 'jsonld', 'sitemap', 'html'];
export const SOURCE_REGISTRY_TYPES = [
  'ats_board',
  'aggregator',
  'indian_employer',
  'government',
  'fresher_internship',
  'manual_only',
];
export const SOURCE_REGISTRY_STATUSES = [
  'active',
  'needs_key',
  'manual_links_only',
  'disabled_after_errors',
];

const sourceRegistrySchema = new mongoose.Schema(
  {
    name: { type: String, required: true, trim: true, maxlength: 160 },
    host: { type: String, required: true, trim: true, lowercase: true, maxlength: 200 },
    url: { type: String, trim: true, maxlength: 1000, default: '' },
    platform: { type: String, trim: true, lowercase: true, maxlength: 60, default: 'career_page' },
    companyIdentifier: { type: String, trim: true, maxlength: 400, default: '' },
    sourceType: {
      type: String,
      enum: SOURCE_REGISTRY_TYPES,
      default: 'indian_employer',
    },
    method: {
      type: String,
      enum: SOURCE_REGISTRY_METHODS,
      default: 'jsonld',
    },
    robotsAllowed: { type: Boolean, default: null },
    robotsCheckedAt: { type: Date, default: null },
    robotsCrawlDelayMs: { type: Number, min: 0, default: 2000 },
    termsReviewedAt: { type: Date, default: null },
    termsNote: { type: String, trim: true, maxlength: 600, default: '' },
    rateLimit: { type: Number, min: 500, default: 2000 },
    attributionRequired: { type: Boolean, default: false },
    attributionText: { type: String, trim: true, maxlength: 240, default: '' },
    manualLinksOnly: { type: Boolean, default: false },
    manualLinksReason: { type: String, trim: true, maxlength: 400, default: '' },
    status: {
      type: String,
      enum: SOURCE_REGISTRY_STATUSES,
      default: 'active',
    },
    enabled: { type: Boolean, default: true },
    addedBy: {
      type: String,
      enum: ['seed', 'system', 'search', 'user'],
      default: 'seed',
    },
    consecutiveFailures: { type: Number, min: 0, default: 0 },
    consecutiveAuthRateErrors: { type: Number, min: 0, default: 0 },
    lastStatusCode: { type: Number, default: null },
    lastRunAt: { type: Date, default: null },
    lastErrorReason: { type: String, trim: true, maxlength: 400, default: '' },
    disabledReason: { type: String, trim: true, maxlength: 400, default: '' },
    schemaVersion: { type: Number, default: 1, min: 1 },
  },
  {
    timestamps: true,
    strict: true,
    autoIndex: false,
  }
);

sourceRegistrySchema.index({ host: 1, platform: 1, companyIdentifier: 1 }, { unique: true });
sourceRegistrySchema.index({ sourceType: 1, status: 1 });
sourceRegistrySchema.index({ host: 1 });

export const SourceRegistry = mongoose.model('SourceRegistry', sourceRegistrySchema, 'source_registry');
