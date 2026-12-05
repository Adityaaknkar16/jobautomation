import mongoose from 'mongoose';

const answerHistorySchema = new mongoose.Schema(
  {
    userId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      required: true,
      index: true,
    },
    questionEncrypted: {
      type: String,
      required: true,
    },
    answerEncrypted: {
      type: String,
      required: true,
    },
    conceptKey: {
      type: String,
      trim: true,
      default: 'general',
      index: true,
    },
    company: {
      type: String,
      trim: true,
      default: '',
    },
    jobId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'Job',
      default: null,
    },
    source: {
      type: String,
      enum: ['manual', 'extension'],
      default: 'manual',
    },
    answeredAt: {
      type: Date,
      default: Date.now,
      index: true,
    },
  },
  { timestamps: true }
);

export const AnswerHistory = mongoose.model('AnswerHistory', answerHistorySchema);
