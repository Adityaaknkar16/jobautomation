import mongoose from 'mongoose';

export const SOURCE_PLATFORMS = [
  'greenhouse',
  'lever',
  'ashby',
  'workable',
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
    lastRunAt: { type: Date, default: null },
    lastRunStatus: {
      type: String,
      enum: ['idle', 'success', 'error'],
      default: 'idle',
    },
    lastRunMessage: { type: String, default: '' },
    lastFetchedCount: { type: Number, default: 0 },
    lastStoredCount: { type: Number, default: 0 },
  },
  { timestamps: true }
);

sourceSchema.index({ userId: 1, platform: 1, companyIdentifier: 1 });

export const Source = mongoose.model('Source', sourceSchema);
