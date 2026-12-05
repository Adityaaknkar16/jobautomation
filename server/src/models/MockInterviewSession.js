import mongoose from 'mongoose';

export const MOCK_ROUND_TYPES = [
  'screening',
  'technical',
  'system_design',
  'behavioral',
  'hiring_manager',
];

export const MOCK_DIFFICULTIES = ['junior', 'mid', 'senior', 'staff'];

const mockInterviewSessionSchema = new mongoose.Schema(
  {
    userId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      required: true,
      index: true,
    },
    jobId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'Job',
      default: null,
    },
    company: {
      type: String,
      required: true,
      trim: true,
      maxlength: 160,
    },
    role: {
      type: String,
      required: true,
      trim: true,
      maxlength: 200,
    },
    roundType: {
      type: String,
      enum: MOCK_ROUND_TYPES,
      default: 'technical',
    },
    difficulty: {
      type: String,
      enum: MOCK_DIFFICULTIES,
      default: 'mid',
    },
    status: {
      type: String,
      enum: ['in_progress', 'completed'],
      default: 'in_progress',
    },
    overallScore: {
      type: Number,
      min: 0,
      max: 100,
      default: null,
    },
    transcriptEncrypted: {
      type: String,
      default: '',
    },
    feedbackEncrypted: {
      type: String,
      default: '',
    },
    provider: {
      type: String,
      default: 'openrouter',
    },
    model: {
      type: String,
      default: '',
    },
  },
  { timestamps: true }
);

mockInterviewSessionSchema.index({ userId: 1, createdAt: -1 });

export const MockInterviewSession = mongoose.model(
  'MockInterviewSession',
  mockInterviewSessionSchema
);
