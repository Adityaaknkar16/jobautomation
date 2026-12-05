import mongoose from 'mongoose';

const oauthTokenSchema = new mongoose.Schema(
  {
    userId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      required: true,
      index: true,
    },
    provider: {
      type: String,
      enum: ['google_gmail', 'google_calendar'],
      required: true,
    },
    accessTokenEncrypted: {
      type: String,
      required: true,
    },
    refreshTokenEncrypted: {
      type: String,
      default: '',
    },
    scopes: {
      type: [String],
      default: [],
    },
    expiresAt: {
      type: Date,
      default: null,
    },
  },
  { timestamps: true }
);

oauthTokenSchema.index({ userId: 1, provider: 1 }, { unique: true });

export const OAuthToken = mongoose.model('OAuthToken', oauthTokenSchema);
