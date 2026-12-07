import mongoose from 'mongoose';

const profileSchema = new mongoose.Schema(
  {
    userId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      required: true,
      unique: true,
    },
    name: { type: String, trim: true, default: '' },
    // Field-level encrypted sensitive contact & salary attributes (AES-256-GCM with user DEK)
    emailEncrypted: { type: String, default: '' },
    phoneEncrypted: { type: String, default: '' },
    cityEncrypted: { type: String, default: '' },
    stateEncrypted: { type: String, default: '' },
    countryEncrypted: { type: String, default: '' },
    pinEncrypted: { type: String, default: '' },
    linkedinEncrypted: { type: String, default: '' },
    githubEncrypted: { type: String, default: '' },
    portfolioEncrypted: { type: String, default: '' },
    currentCTCEncrypted: { type: String, default: '' },
    expectedCTCEncrypted: { type: String, default: '' },
    workAuthorizationEncrypted: { type: String, default: '' },

    currentCompany: { type: String, trim: true, default: '' },
    currentTitle: { type: String, trim: true, default: '' },
    totalExperience: { type: Number, min: 0, max: 60, default: 0 },
    isFresher: { type: Boolean, default: false },
    noticePeriod: { type: String, trim: true, default: '' },
    education: { type: String, trim: true, default: '' },
    college: { type: String, trim: true, default: '' },
    graduationYear: { type: Number, min: 1950, max: 2040, default: null },
    skills: { type: [String], default: [] },
    willingToRelocate: { type: Boolean, default: false },

    // Portfolio generator fields (later phase)
    portfolioSlug: { type: String, trim: true, lowercase: true, sparse: true, unique: true },
    portfolioPublished: { type: Boolean, default: false },
    portfolioTemplate: {
      type: String,
      enum: ['minimal', 'modern', 'classic'],
      default: 'modern',
    },
  },
  { timestamps: true }
);

export const Profile = mongoose.model('Profile', profileSchema);
