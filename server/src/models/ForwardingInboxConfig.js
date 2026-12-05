import mongoose from 'mongoose';

const forwardingInboxConfigSchema = new mongoose.Schema(
  {
    userId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      required: true,
      unique: true,
    },
    addressTokenHash: {
      type: String,
      required: true,
      unique: true,
      index: true,
    },
    addressLocalEncrypted: {
      type: String,
      required: true,
    },
    allowedSenders: {
      type: [String],
      default: [],
    },
    enabled: {
      type: Boolean,
      default: true,
    },
  },
  { timestamps: true }
);

export const ForwardingInboxConfig = mongoose.model(
  'ForwardingInboxConfig',
  forwardingInboxConfigSchema
);
