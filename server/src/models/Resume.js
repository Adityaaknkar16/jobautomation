import mongoose from 'mongoose';

const resumeSchema = new mongoose.Schema(
  {
    userId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      required: true,
      index: true,
    },
    isMaster: {
      type: Boolean,
      default: false,
      index: true,
    },
    isBaseVersion: {
      type: Boolean,
      default: false,
      index: true,
    },
    baseCategory: {
      type: String,
      trim: true,
      default: 'General',
    },
    templateStyle: {
      type: String,
      enum: ['classic', 'modern-clean', 'compact'],
      default: 'classic',
    },
    title: {
      type: String,
      required: true,
      trim: true,
      default: 'Master Resume',
    },
    jobId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'Job',
      default: null,
    },
    // Encrypted fields (AES-256-GCM with user DEK)
    originalFileNameEncrypted: { type: String, default: '' },
    mimeType: { type: String, trim: true, default: '' },
    encryptedFileKey: { type: String, default: '' },
    rawTextEncrypted: { type: String, default: '' },
    structuredEncrypted: { type: String, default: '' },

    tailorMeta: {
      matchScore: { type: Number, min: 0, max: 100, default: null },
      matchedKeywords: { type: [String], default: [] },
      missingKeywords: { type: [String], default: [] },
      supportedMissingKeywords: { type: [String], default: [] },
      provider: { type: String, default: '' },
      model: { type: String, default: '' },
    },
  },
  { timestamps: true }
);

resumeSchema.index({ userId: 1, isMaster: 1 });
resumeSchema.index({ userId: 1, jobId: 1 });

export const Resume = mongoose.model('Resume', resumeSchema);
