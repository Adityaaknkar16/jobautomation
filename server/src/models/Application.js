import mongoose from 'mongoose';
import { JOB_STATUSES } from './Job.js';

const historyEntrySchema = new mongoose.Schema(
  {
    fromStatus: {
      type: String,
      enum: [...JOB_STATUSES, null],
      default: null,
    },
    toStatus: {
      type: String,
      enum: JOB_STATUSES,
      required: true,
    },
    noteEncrypted: {
      type: String,
      default: '',
    },
    source: {
      type: String,
      enum: ['manual', 'kanban', 'gmail', 'extension', 'seed'],
      default: 'manual',
    },
    changedAt: {
      type: Date,
      default: Date.now,
    },
  },
  { _id: true }
);

const applicationSchema = new mongoose.Schema(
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
      required: true,
      unique: true,
    },
    currentStatus: {
      type: String,
      enum: JOB_STATUSES,
      required: true,
      default: 'Saved',
    },
    history: {
      type: [historyEntrySchema],
      default: [],
    },
  },
  { timestamps: true }
);

applicationSchema.index({ userId: 1, currentStatus: 1 });

export const Application = mongoose.model('Application', applicationSchema);
