import mongoose from 'mongoose';

const jobSnapshotSchema = new mongoose.Schema(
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
      index: true,
    },
    trigger: {
      type: String,
      enum: ['saved', 'applied', 'manual', 'extension', 'telegram'],
      default: 'manual',
    },
    company: { type: String, required: true, trim: true },
    title: { type: String, required: true, trim: true },
    urlEncrypted: { type: String, default: '' },
    canonicalUrlHash: { type: String, default: '', index: true },
    jdTextEncrypted: { type: String, default: '' },
    jdFingerprint: { type: String, default: '', index: true },
    postedDate: { type: Date, default: null },
    retrievedAt: { type: Date, default: Date.now },
  },
  { timestamps: true }
);

jobSnapshotSchema.index({ userId: 1, jobId: 1, retrievedAt: -1 });

export const JobSnapshot = mongoose.model('JobSnapshot', jobSnapshotSchema);
