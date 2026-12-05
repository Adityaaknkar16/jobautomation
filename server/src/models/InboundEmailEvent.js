import mongoose from 'mongoose';
import { JOB_STATUSES } from './Job.js';

const inboundEmailEventSchema = new mongoose.Schema(
  {
    userId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      required: true,
      index: true,
    },
    messageId: {
      type: String,
      required: true,
      trim: true,
    },
    fromAddressEncrypted: { type: String, default: '' },
    subjectEncrypted: { type: String, default: '' },
    bodyEncrypted: { type: String, default: '' },
    matchedJobId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'Job',
      default: null,
    },
    matchedCompany: { type: String, default: '' },
    suggestedStatus: {
      type: String,
      enum: [...JOB_STATUSES, null],
      default: null,
    },
    matchConfidence: { type: Number, min: 0, max: 100, default: 0 },
    reviewState: {
      type: String,
      enum: ['pending', 'confirmed', 'dismissed'],
      default: 'pending',
      index: true,
    },
    receivedAt: { type: Date, default: Date.now },
  },
  { timestamps: true }
);

inboundEmailEventSchema.index({ userId: 1, messageId: 1 }, { unique: true });

export const InboundEmailEvent = mongoose.model('InboundEmailEvent', inboundEmailEventSchema);
