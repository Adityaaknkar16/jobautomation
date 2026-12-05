import mongoose from 'mongoose';

const companyResearchSchema = new mongoose.Schema(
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
    },
    company: {
      type: String,
      required: true,
      trim: true,
      maxlength: 160,
    },
    role: {
      type: String,
      trim: true,
      maxlength: 200,
      default: '',
    },
    provider: {
      type: String,
      default: 'local',
    },
    model: {
      type: String,
      default: 'deterministic',
    },
    cardEncrypted: {
      type: String,
      required: true,
    },
  },
  { timestamps: true }
);

companyResearchSchema.index({ userId: 1, createdAt: -1 });

export const CompanyResearch = mongoose.model('CompanyResearch', companyResearchSchema);
