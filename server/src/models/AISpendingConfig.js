import mongoose from 'mongoose';

const aiSpendingConfigSchema = new mongoose.Schema(
  {
    userId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      required: true,
      unique: true,
    },
    monthlyCapUsd: {
      type: Number,
      min: 0,
      max: 10000,
      default: 10,
    },
    warningThresholdPercent: {
      type: Number,
      min: 1,
      max: 100,
      default: 80,
    },
    perFeatureLimits: {
      tailor: { type: Number, min: 1, max: 500, default: 25 },
      email: { type: Number, min: 1, max: 500, default: 30 },
      answer: { type: Number, min: 1, max: 500, default: 60 },
      prep: { type: Number, min: 1, max: 500, default: 25 },
      mock: { type: Number, min: 1, max: 500, default: 50 },
      debrief: { type: Number, min: 1, max: 500, default: 20 },
      linkedin: { type: Number, min: 1, max: 500, default: 15 },
      company_card: { type: Number, min: 1, max: 500, default: 20 },
    },
  },
  { timestamps: true }
);

export const AISpendingConfig = mongoose.model('AISpendingConfig', aiSpendingConfigSchema);
