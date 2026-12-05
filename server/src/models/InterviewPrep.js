import mongoose from 'mongoose';

export const PREP_ROUND_TYPES = [
  'screening',
  'technical',
  'system_design',
  'behavioral',
  'hiring_manager',
  'final',
];

const interviewPrepSchema = new mongoose.Schema(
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
      index: true,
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
      enum: PREP_ROUND_TYPES,
      default: 'technical',
    },
    provider: {
      type: String,
      default: 'local',
    },
    model: {
      type: String,
      default: 'deterministic',
    },
    prepKitEncrypted: {
      type: String,
      required: true,
    },
  },
  { timestamps: true }
);

interviewPrepSchema.index({ userId: 1, createdAt: -1 });

export const InterviewPrep = mongoose.model('InterviewPrep', interviewPrepSchema);
