import mongoose from 'mongoose';

const discoveryEventSchema = new mongoose.Schema(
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
      default: null,
      index: true,
    },
    platform: { type: String, trim: true, default: '' },
    sourceName: { type: String, trim: true, default: '' },
    eventType: {
      type: String,
      enum: [
        'source_run',
        'source_disabled',
        'company_discovered',
        'filter_drop',
        'cron_batch',
      ],
      required: true,
    },
    status: {
      type: String,
      enum: ['ok', 'error', 'skipped'],
      default: 'ok',
    },
    reasonCode: { type: String, trim: true, default: '' },
    message: { type: String, trim: true, default: '' },
    jobsFound: { type: Number, default: 0 },
    jobsNew: { type: Number, default: 0 },
    jobsUpdated: { type: Number, default: 0 },
    jobsClosed: { type: Number, default: 0 },
    durationMs: { type: Number, default: 0 },
  },
  { timestamps: true }
);

discoveryEventSchema.index({ userId: 1, createdAt: -1 });
discoveryEventSchema.index({ createdAt: 1 }, { expireAfterSeconds: 30 * 24 * 60 * 60 });

export const DiscoveryEvent = mongoose.model('DiscoveryEvent', discoveryEventSchema);
