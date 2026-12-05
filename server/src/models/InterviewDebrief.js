import mongoose from 'mongoose';

export const DEBRIEF_OUTCOMES = ['pending', 'passed', 'rejected', 'withdrew'];

const interviewDebriefSchema = new mongoose.Schema(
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
    roundName: {
      type: String,
      trim: true,
      maxlength: 120,
      default: 'Technical Interview',
    },
    interviewDate: {
      type: Date,
      default: Date.now,
    },
    outcome: {
      type: String,
      enum: DEBRIEF_OUTCOMES,
      default: 'pending',
    },
    confidenceRating: {
      type: Number,
      min: 1,
      max: 5,
      default: 3,
    },
    interviewersEncrypted: {
      type: String,
      default: '',
    },
    questionsAskedEncrypted: {
      type: String,
      default: '',
    },
    wentWellEncrypted: {
      type: String,
      default: '',
    },
    toImproveEncrypted: {
      type: String,
      default: '',
    },
    notesEncrypted: {
      type: String,
      default: '',
    },
    followUpDraftEncrypted: {
      type: String,
      default: '',
    },
  },
  { timestamps: true }
);

interviewDebriefSchema.index({ userId: 1, interviewDate: -1 });

export const InterviewDebrief = mongoose.model('InterviewDebrief', interviewDebriefSchema);
