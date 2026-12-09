import mongoose from 'mongoose';

export const ATS_TYPES = [
  'greenhouse',
  'lever',
  'ashby',
  'workable',
  'smartrecruiters',
  'recruitee',
  'teamtailor',
  'personio',
  'career_page',
  'sitemap',
  'rss',
  'custom',
  'unknown',
];

const companySchema = new mongoose.Schema(
  {
    name: { type: String, required: true, trim: true, maxlength: 180 },
    normalizedName: { type: String, required: true, trim: true, lowercase: true, maxlength: 180 },
    domain: { type: String, trim: true, lowercase: true, maxlength: 180, default: '' },
    atsType: {
      type: String,
      enum: ATS_TYPES,
      default: 'unknown',
    },
    atsBoardSlug: { type: String, trim: true, maxlength: 200, default: '' },
    careersUrl: { type: String, trim: true, maxlength: 1000, default: '' },
    discoveredBy: {
      type: String,
      enum: ['seed', 'search', 'manual'],
      default: 'manual',
    },
    isActive: { type: Boolean, default: true },
    lastCheckedAt: { type: Date, default: null },
    lastSuccessAt: { type: Date, default: null },
    consecutiveFailures: { type: Number, min: 0, default: 0 },
    robotsStatus: {
      type: String,
      enum: ['allowed', 'disallowed', 'unknown', 'error'],
      default: 'unknown',
    },
    notes: { type: String, trim: true, maxlength: 1000, default: '' },
    schemaVersion: { type: Number, default: 1, min: 1 },
  },
  {
    timestamps: true,
    strict: true,
    autoIndex: false,
  }
);

companySchema.index({ normalizedName: 1 }, { unique: true });
companySchema.index({ isActive: 1, lastCheckedAt: 1 });

export const Company = mongoose.model('Company', companySchema, 'companies');
