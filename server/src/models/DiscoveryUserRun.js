import mongoose from 'mongoose';

const perSourceProgressSchema = new mongoose.Schema(
  {
    sourceId: { type: String, trim: true, maxlength: 80, default: '' },
    name: { type: String, trim: true, maxlength: 160, default: '' },
    platform: { type: String, trim: true, maxlength: 60, default: '' },
    status: { type: String, enum: ['success', 'error', 'skipped'], default: 'success' },
    fetched: { type: Number, min: 0, default: 0 },
    matched: { type: Number, min: 0, default: 0 },
    storedNew: { type: Number, min: 0, default: 0 },
    updatedCount: { type: Number, min: 0, default: 0 },
    closedCount: { type: Number, min: 0, default: 0 },
    error: { type: String, trim: true, maxlength: 500, default: '' },
  },
  { _id: false }
);

const discoveryUserRunSchema = new mongoose.Schema(
  {
    userId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      required: true,
      index: true,
    },
    trigger: {
      type: String,
      enum: ['manual', 'quick_search', 'cron', 'api'],
      default: 'manual',
    },
    status: {
      type: String,
      enum: ['running', 'completed', 'partial', 'failed'],
      default: 'running',
    },
    totalSources: { type: Number, min: 0, default: 0 },
    processedSources: { type: Number, min: 0, default: 0 },
    cursorIndex: { type: Number, min: 0, default: 0 },
    fetchedCount: { type: Number, min: 0, default: 0 },
    matchedCount: { type: Number, min: 0, default: 0 },
    storedNew: { type: Number, min: 0, default: 0 },
    updatedCount: { type: Number, min: 0, default: 0 },
    failedCount: { type: Number, min: 0, default: 0 },
    errorMessage: { type: String, trim: true, maxlength: 500, default: '' },
    sourceResults: { type: [perSourceProgressSchema], default: [] },
    startedAt: { type: Date, required: true, default: Date.now },
    finishedAt: { type: Date, default: null },
    schemaVersion: { type: Number, default: 1, min: 1 },
  },
  {
    timestamps: true,
    autoIndex: false,
  }
);

discoveryUserRunSchema.index({ userId: 1, startedAt: -1 });
discoveryUserRunSchema.index({ startedAt: 1 }, { expireAfterSeconds: 30 * 24 * 60 * 60 });

export const DiscoveryUserRun = mongoose.model(
  'DiscoveryUserRun',
  discoveryUserRunSchema,
  'discovery_user_runs'
);
