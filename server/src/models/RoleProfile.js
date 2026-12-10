import mongoose from 'mongoose';

const weightedTitleSchema = new mongoose.Schema(
  {
    title: { type: String, required: true, trim: true, maxlength: 140 },
    weight: { type: Number, min: 0.1, max: 3, default: 1 },
    source: { type: String, enum: ['user', 'ai', 'alias'], default: 'user' },
  },
  { _id: false }
);

const roleProfileSchema = new mongoose.Schema(
  {
    userId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      required: true,
      unique: true,
    },
    targetTitles: { type: [weightedTitleSchema], default: [] },
    titleSynonyms: { type: [weightedTitleSchema], default: [] },
    mustHaveSkills: { type: [String], default: [] },
    niceToHaveSkills: { type: [String], default: [] },
    avoidSkills: { type: [String], default: [] },
    experienceMin: { type: Number, min: 0, max: 50, default: 0 },
    experienceMax: { type: Number, min: 0, max: 50, default: 3 },
    employmentTypes: {
      type: [String],
      default: ['full_time'],
    },
    locations: { type: [String], default: [] },
    preferredCountries: { type: [String], default: ['IN'] },
    preferredCities: { type: [String], default: [] },
    remotePreference: {
      type: String,
      enum: ['any', 'india_remote', 'worldwide_remote', 'onsite_hybrid'],
      default: 'any',
    },
    acceptedTimezoneOverlapHours: { type: Number, min: 0, max: 12, default: 4 },
    showVisaRelocationJobs: { type: Boolean, default: false },
    remoteFromIndia: { type: Boolean, default: true },
    allowWorldwideRemote: { type: Boolean, default: true },
    minSalary: { type: Number, min: 0, default: null },
    minSalaryCurrency: { type: String, trim: true, uppercase: true, default: 'INR' },
    excludedCompanies: { type: [String], default: [] },
    excludedKeywords: { type: [String], default: [] },
    language: { type: String, trim: true, default: 'en' },
    generatedFromResume: { type: Boolean, default: false },
    reviewed: { type: Boolean, default: false },
  },
  { timestamps: true }
);

export const RoleProfile = mongoose.model('RoleProfile', roleProfileSchema);
