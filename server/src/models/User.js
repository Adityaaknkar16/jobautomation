import mongoose from 'mongoose';
import argon2 from 'argon2';

const knownDeviceSchema = new mongoose.Schema(
  {
    fingerprintHash: { type: String, required: true },
    userAgentSummary: { type: String, default: '' },
    lastSeenAt: { type: Date, default: Date.now },
  },
  { _id: false }
);

const userSchema = new mongoose.Schema(
  {
    name: {
      type: String,
      required: true,
      trim: true,
    },
    emailHash: {
      type: String,
      required: true,
      unique: true,
      index: true,
    },
    emailEncrypted: {
      type: String,
      required: true,
    },
    passwordHash: {
      type: String,
      required: true,
      select: false,
    },
    emailVerified: {
      type: Boolean,
      default: false,
    },
    emailVerificationTokenHash: {
      type: String,
      default: null,
      select: false,
    },
    emailVerificationExpiresAt: {
      type: Date,
      default: null,
    },
    passwordResetTokenHash: {
      type: String,
      default: null,
      select: false,
    },
    passwordResetExpiresAt: {
      type: Date,
      default: null,
    },
    twoFactorEnabled: {
      type: Boolean,
      default: false,
    },
    twoFactorSecretEncrypted: {
      type: String,
      default: null,
      select: false,
    },
    twoFactorPendingSecretEncrypted: {
      type: String,
      default: null,
      select: false,
    },
    twoFactorRecoveryCodeHashes: {
      type: [String],
      default: [],
      select: false,
    },
    failedLoginAttempts: {
      type: Number,
      default: 0,
    },
    lastFailedLoginAt: {
      type: Date,
      default: null,
    },
    lockUntil: {
      type: Date,
      default: null,
    },
    panicLocked: {
      type: Boolean,
      default: false,
    },
    panicLockedAt: {
      type: Date,
      default: null,
    },
    panicAlertTokenHash: {
      type: String,
      default: null,
      select: false,
    },
    panicAlertExpiresAt: {
      type: Date,
      default: null,
    },
    knownDevices: {
      type: [knownDeviceSchema],
      default: [],
    },
    telegramChatId: {
      type: String,
      default: null,
    },
    telegramLinkedAt: {
      type: Date,
      default: null,
    },
    dataKeyCiphertext: {
      type: String,
      required: true,
      select: false,
    },
    dataKeyVersion: {
      type: String,
      required: true,
      default: 'k1',
    },
    privacyMode: {
      type: Boolean,
      default: true,
    },
    lastDiscoveryVisitAt: {
      type: Date,
      default: null,
    },
    previousDiscoveryVisitAt: {
      type: Date,
      default: null,
    },
  },
  { timestamps: true }
);

userSchema.methods.comparePassword = async function comparePassword(candidatePassword) {
  return argon2.verify(this.passwordHash, candidatePassword);
};

userSchema.statics.hashPassword = async function hashPassword(plainPassword) {
  return argon2.hash(plainPassword, {
    type: argon2.argon2id,
    memoryCost: 65536,
    timeCost: 3,
    parallelism: 1,
  });
};

export const User = mongoose.model('User', userSchema);
