import mongoose from 'mongoose';

const webAuthnChallengeSchema = new mongoose.Schema(
  {
    challengeId: {
      type: String,
      required: true,
      unique: true,
      index: true,
    },
    challenge: {
      type: String,
      required: true,
    },
    type: {
      type: String,
      enum: ['registration', 'authentication'],
      required: true,
    },
    userId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      default: null,
    },
    expiresAt: {
      type: Date,
      required: true,
      index: { expires: 0 },
    },
  },
  { timestamps: true }
);

export const WebAuthnChallenge = mongoose.model('WebAuthnChallenge', webAuthnChallengeSchema);
