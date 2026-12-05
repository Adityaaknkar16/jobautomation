import mongoose from 'mongoose';

export const AI_FEATURES = [
  'tailor',
  'email',
  'answer',
  'prep',
  'mock',
  'debrief',
  'linkedin',
  'company_card',
];

const aiUsageLogSchema = new mongoose.Schema(
  {
    userId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      required: true,
      index: true,
    },
    feature: {
      type: String,
      enum: AI_FEATURES,
      required: true,
      index: true,
    },
    provider: {
      type: String,
      enum: ['openrouter', 'gemini', 'local'],
      required: true,
    },
    model: {
      type: String,
      required: true,
      trim: true,
    },
    inputTokens: {
      type: Number,
      required: true,
      min: 0,
    },
    outputTokens: {
      type: Number,
      required: true,
      min: 0,
    },
    estimatedCostUsd: {
      type: Number,
      required: true,
      min: 0,
    },
  },
  { timestamps: true }
);

aiUsageLogSchema.index({ userId: 1, createdAt: -1 });
aiUsageLogSchema.index({ userId: 1, feature: 1, createdAt: -1 });

export const AIUsageLog = mongoose.model('AIUsageLog', aiUsageLogSchema);
