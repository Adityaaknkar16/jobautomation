import mongoose from 'mongoose';

const qualityFlagSchema = new mongoose.Schema(
  {
    code: { type: String, required: true },
    severity: { type: String, enum: ['low', 'medium', 'high'], default: 'medium' },
    label: { type: String, required: true },
    reason: { type: String, required: true },
  },
  { _id: false }
);

const discoveredJobSchema = new mongoose.Schema(
  {
    userId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      required: true,
      index: true,
    },
    sourceId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'Source',
      required: true,
      index: true,
    },
    platform: { type: String, required: true },
    company: { type: String, required: true, trim: true },
    title: { type: String, required: true, trim: true },
    canonicalUrlHash: { type: String, required: true, index: true },
    jdFingerprint: { type: String, default: '', index: true },

    // Encrypted fields (AES-256-GCM with user DEK)
    linkEncrypted: { type: String, required: true },
    locationEncrypted: { type: String, default: '' },
    descriptionEncrypted: { type: String, default: '' },

    salaryRangeText: { type: String, trim: true, default: '' },
    postedDate: { type: Date, default: null },
    workMode: {
      type: String,
      enum: ['remote', 'wfo', 'hybrid', 'unknown'],
      default: 'unknown',
      index: true,
    },
    jobType: {
      type: String,
      enum: ['full_time', 'internship', 'contract'],
      default: 'full_time',
      index: true,
    },
    region: {
      type: String,
      enum: ['india', 'worldwide', 'other_countries'],
      default: 'other_countries',
      index: true,
    },
    matchScore: { type: Number, min: 0, max: 100, default: 0 },
    verdict: { type: String, enum: ['Yes', 'Maybe', 'No'], default: 'Maybe' },
    verdictReasons: { type: [String], default: [] },
    qualityFlags: { type: [qualityFlagSchema], default: [] },
    repostCount: { type: Number, default: 1 },
    status: {
      type: String,
      enum: ['new', 'saved', 'dismissed'],
      default: 'new',
      index: true,
    },
    savedJobId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'Job',
      default: null,
    },
    discoveredAt: { type: Date, default: Date.now },
  },
  { timestamps: true }
);

discoveredJobSchema.index({ userId: 1, canonicalUrlHash: 1 }, { unique: true });
discoveredJobSchema.index({ userId: 1, status: 1, matchScore: -1 });
discoveredJobSchema.index({ userId: 1, status: 1, region: 1, jobType: 1, workMode: 1 });

export const DiscoveredJob = mongoose.model('DiscoveredJob', discoveredJobSchema);
