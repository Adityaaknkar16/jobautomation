import mongoose from 'mongoose';

const apiKeySecretSchema = new mongoose.Schema(
  {
    userId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      required: true,
      index: true,
    },
    provider: {
      type: String,
      enum: ['openrouter', 'gemini'],
      required: true,
    },
    apiKeyEncrypted: {
      type: String,
      required: true,
    },
    last4: {
      type: String,
      required: true,
    },
    defaultModel: {
      type: String,
      trim: true,
      default: '',
    },
    isPreferred: {
      type: Boolean,
      default: false,
    },
    revokedAt: {
      type: Date,
      default: null,
    },
  },
  { timestamps: true }
);

apiKeySecretSchema.index({ userId: 1, provider: 1 }, { unique: true });

export const ApiKeySecret = mongoose.model('ApiKeySecret', apiKeySecretSchema);
