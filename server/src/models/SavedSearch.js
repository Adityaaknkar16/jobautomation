import mongoose from 'mongoose';

const savedSearchSchema = new mongoose.Schema(
  {
    userId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      required: true,
      index: true,
    },
    name: { type: String, required: true, trim: true, maxlength: 120 },
    keywords: { type: [String], default: [] },
    locations: { type: [String], default: [] },
    platforms: { type: [String], default: [] },
    remoteType: {
      type: String,
      enum: ['all', 'remote', 'hybrid', 'onsite'],
      default: 'all',
    },
    jobType: {
      type: String,
      enum: ['all', 'full_time', 'internship', 'contract'],
      default: 'all',
    },
    region: {
      type: String,
      enum: ['all', 'india', 'worldwide', 'other_countries'],
      default: 'all',
    },
    minScore: { type: Number, min: 0, max: 100, default: 20 },
    notifyOnMatch: { type: Boolean, default: true },
    lastRunAt: { type: Date, default: null },
    lastMatchCount: { type: Number, default: 0 },
  },
  { timestamps: true }
);

savedSearchSchema.index({ userId: 1, updatedAt: -1 });

export const SavedSearch = mongoose.model('SavedSearch', savedSearchSchema);
