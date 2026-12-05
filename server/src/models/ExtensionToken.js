import mongoose from 'mongoose';

const extensionTokenSchema = new mongoose.Schema(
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
      default: 'Chrome Extension',
    },
    tokenHash: {
      type: String,
      required: true,
      unique: true,
      index: true,
    },
    tokenPrefix: {
      type: String,
      required: true,
    },
    scopes: {
      type: [String],
      enum: ['read:profile', 'write:jobs', 'read:answers', 'ai:answer'],
      default: ['read:profile', 'write:jobs', 'read:answers', 'ai:answer'],
    },
    expiresAt: {
      type: Date,
      required: true,
      index: true,
    },
    lastUsedAt: {
      type: Date,
      default: null,
    },
    revokedAt: {
      type: Date,
      default: null,
    },
  },
  { timestamps: true }
);

export const ExtensionToken = mongoose.model('ExtensionToken', extensionTokenSchema);
