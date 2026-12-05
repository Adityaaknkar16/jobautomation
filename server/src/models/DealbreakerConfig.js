import mongoose from 'mongoose';

const dealbreakerConfigSchema = new mongoose.Schema(
  {
    userId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      required: true,
      unique: true,
    },
    minSalaryAnnual: { type: Number, min: 0, default: 0 },
    salaryCurrency: { type: String, trim: true, default: 'INR' },
    allowedLocations: { type: [String], default: [] },
    excludedCompanies: { type: [String], default: [] },
    excludedKeywords: { type: [String], default: [] },
    maxExperienceGapYears: { type: Number, min: 0, max: 20, default: 2 },
    weights: {
      skills: { type: Number, min: 0, max: 100, default: 40 },
      experience: { type: Number, min: 0, max: 100, default: 20 },
      salary: { type: Number, min: 0, max: 100, default: 15 },
      location: { type: Number, min: 0, max: 100, default: 15 },
      quality: { type: Number, min: 0, max: 100, default: 10 },
    },
  },
  { timestamps: true }
);

export const DealbreakerConfig = mongoose.model('DealbreakerConfig', dealbreakerConfigSchema);
