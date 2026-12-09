import mongoose from 'mongoose';

const versionChangeSchema = new mongoose.Schema(
  {
    field: { type: String, required: true, trim: true, maxlength: 80 },
    oldValue: { type: mongoose.Schema.Types.Mixed, default: null },
    newValue: { type: mongoose.Schema.Types.Mixed, default: null },
  },
  { _id: false }
);

const jobVersionSchema = new mongoose.Schema(
  {
    jobId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'PublicJob',
      required: true,
    },
    changedAt: {
      type: Date,
      required: true,
      default: Date.now,
    },
    changes: {
      type: [versionChangeSchema],
      default: [],
    },
    // Stored only when descriptionHash actually changed
    descriptionText: {
      type: String,
      maxlength: 50000,
      default: undefined,
    },
    schemaVersion: {
      type: Number,
      default: 1,
      min: 1,
    },
  },
  {
    timestamps: false,
    strict: true,
    autoIndex: false,
  }
);

jobVersionSchema.index({ jobId: 1, changedAt: -1 });

export const JobVersion = mongoose.model('JobVersion', jobVersionSchema, 'job_versions');
