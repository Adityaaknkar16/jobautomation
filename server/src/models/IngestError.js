import mongoose from 'mongoose';

const ingestErrorSchema = new mongoose.Schema(
  {
    source: { type: String, required: true, trim: true, maxlength: 120 },
    sourceId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'Source',
      default: null,
    },
    reason: { type: String, required: true, trim: true, maxlength: 1000 },
    errorCode: { type: String, trim: true, maxlength: 80, default: 'VALIDATION_ERROR' },
    payloadHash: { type: String, required: true, trim: true, maxlength: 128 },
    createdAt: { type: Date, required: true, default: Date.now },
    schemaVersion: { type: Number, default: 1, min: 1 },
  },
  {
    timestamps: false,
    strict: true,
    autoIndex: false,
  }
);

// 14-day TTL index for dead-letter ingest errors
ingestErrorSchema.index({ createdAt: 1 }, { expireAfterSeconds: 14 * 24 * 60 * 60 });
ingestErrorSchema.index({ source: 1, createdAt: -1 });

export const IngestError = mongoose.model('IngestError', ingestErrorSchema, 'ingest_errors');
