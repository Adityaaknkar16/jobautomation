import mongoose from 'mongoose';

const alertSettingsSchema = new mongoose.Schema(
  {
    userId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      required: true,
      unique: true,
    },
    digestEnabled: { type: Boolean, default: false },
    preferredTimeUtc: { type: String, trim: true, default: '08:30' },
    channels: {
      email: { type: Boolean, default: true },
      webPush: { type: Boolean, default: false },
      telegram: { type: Boolean, default: false },
    },
    minScore: { type: Number, min: 0, max: 100, default: 65 },
    lastDigestSentAt: { type: Date, default: null },
    webPushSubscriptionEncrypted: { type: String, default: '' },
  },
  { timestamps: true }
);

export const AlertSettings = mongoose.model('AlertSettings', alertSettingsSchema);
