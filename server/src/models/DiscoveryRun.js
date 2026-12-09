import mongoose from 'mongoose';

const runErrorSchema = new mongoose.Schema(
  {
    code: { type: String, trim: true, maxlength: 80, default: 'UNKNOWN' },
    message: { type: String, trim: true, maxlength: 1000, default: '' },
  },
  { _id: false }
);

const perSourceStatSchema = new mongoose.Schema(
  {
    source: { type: String, required: true, trim: true, maxlength: 120 },
    requests: { type: Number, min: 0, default: 0 },
    jobsFound: { type: Number, min: 0, default: 0 },
    created: { type: Number, min: 0, default: 0 },
    updated: { type: Number, min: 0, default: 0 },
    closed: { type: Number, min: 0, default: 0 },
    errors: { type: [runErrorSchema], default: [] },
  },
  { _id: false, suppressReservedKeysWarning: true }
);

const discoveryRunSchema = new mongoose.Schema(
  {
    startedAt: { type: Date, required: true, default: Date.now },
    finishedAt: { type: Date, default: null },
    trigger: {
      type: String,
      enum: ['manual', 'cron', 'api', 'test'],
      default: 'manual',
    },
    perSource: {
      type: [perSourceStatSchema],
      default: [],
    },
    status: {
      type: String,
      enum: ['running', 'completed', 'partial', 'failed', 'paused_budget'],
      default: 'running',
    },
    cursor: { type: Number, min: 0, default: 0 },
    schemaVersion: { type: Number, default: 1, min: 1 },
  },
  {
    timestamps: false,
    strict: true,
    autoIndex: false,
  }
);

// 30-day TTL index on discovery run logs
discoveryRunSchema.index({ startedAt: 1 }, { expireAfterSeconds: 30 * 24 * 60 * 60 });

export const DiscoveryRun = mongoose.model('DiscoveryRun', discoveryRunSchema, 'discovery_runs');
