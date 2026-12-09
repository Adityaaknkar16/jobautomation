import mongoose from 'mongoose';

const rawPayloadSchema = new mongoose.Schema(
  {
    sourceId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'Source',
      required: true,
    },
    sourceName: { type: String, trim: true, maxlength: 120, default: '' },
    platform: { type: String, required: true, trim: true, maxlength: 60 },
    compressedPayload: { type: Buffer, required: true },
    contentHash: { type: String, required: true, trim: true, maxlength: 128 },
    byteSize: { type: Number, min: 0, default: 0 },
    createdAt: { type: Date, required: true, default: Date.now },
    schemaVersion: { type: Number, default: 1, min: 1 },
  },
  {
    timestamps: false,
    strict: true,
    autoIndex: false,
  }
);

// 7-day TTL index for debug raw payloads
rawPayloadSchema.index({ createdAt: 1 }, { expireAfterSeconds: 7 * 24 * 60 * 60 });
rawPayloadSchema.index({ sourceId: 1, createdAt: -1 });

export const RawPayload = mongoose.model('RawPayload', rawPayloadSchema, 'raw_payloads');
