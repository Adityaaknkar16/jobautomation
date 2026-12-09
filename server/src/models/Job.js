import mongoose from 'mongoose';

export const JOB_STATUSES = ['Saved', 'Applied', 'Interview', 'Offer', 'Rejected'];

const jobSchema = new mongoose.Schema(
  {
    userId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      required: true,
      index: true,
    },
    company: {
      type: String,
      required: true,
      trim: true,
    },
    title: {
      type: String,
      required: true,
      trim: true,
    },
    // Encrypted sensitive job fields (AES-256-GCM with user DEK)
    linkEncrypted: { type: String, default: '' },
    locationEncrypted: { type: String, default: '' },
    jdTextEncrypted: { type: String, default: '' },
    notesEncrypted: { type: String, default: '' },
    canonicalUrlHash: { type: String, default: '', index: true },
    jdFingerprint: { type: String, default: '', index: true },
    postedDate: { type: Date, default: null },
    salaryRangeText: { type: String, trim: true, default: '' },

    source: {
      type: String,
      trim: true,
      default: 'Manual',
    },
    status: {
      type: String,
      enum: JOB_STATUSES,
      default: 'Saved',
      index: true,
    },
    followUpDate: {
      type: Date,
      default: null,
      index: true,
    },
    matchScore: {
      type: Number,
      min: 0,
      max: 100,
      default: null,
    },
    linkedResumeVersionId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'Resume',
      default: null,
    },
    emailStyleUsed: {
      type: String,
      trim: true,
      default: '',
    },
    appliedAt: {
      type: Date,
      default: null,
    },
    order: {
      type: Number,
      default: 0,
    },
  },
  { timestamps: true }
);

jobSchema.index({ userId: 1, status: 1, order: 1 });
jobSchema.index({ userId: 1, company: 1, title: 1 });

export const Job = mongoose.model('Job', jobSchema, 'tracker_jobs');
