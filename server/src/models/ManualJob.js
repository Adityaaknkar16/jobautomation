import mongoose from 'mongoose';
import {
  EMPLOYMENT_TYPES,
  PUBLIC_JOB_STATUSES,
  REMOTE_TYPES,
  SALARY_PERIODS,
  SENIORITY_LEVELS,
} from './PublicJob.js';
import { encryptedEnvelopeSchema } from './UserJob.js';

const manualLocationSchema = new mongoose.Schema(
  {
    city: { type: String, trim: true, maxlength: 120, default: '' },
    state: { type: String, trim: true, maxlength: 120, default: '' },
    country: { type: String, trim: true, uppercase: true, maxlength: 4, default: '' },
    remote: { type: Boolean, default: false },
  },
  { _id: false }
);

const manualJobSchema = new mongoose.Schema(
  {
    userId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      required: true,
    },
    linkedSharedJobId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'PublicJob',
      default: null,
    },
    fingerprint: { type: String, required: true, trim: true, maxlength: 128 },
    canonicalUrlHash: { type: String, trim: true, maxlength: 128, default: '' },
    title: { type: String, required: true, trim: true, maxlength: 240 },
    normalizedTitle: { type: String, trim: true, lowercase: true, maxlength: 240, default: '' },
    company: { type: String, required: true, trim: true, maxlength: 180 },
    companyDomain: { type: String, trim: true, lowercase: true, maxlength: 180, default: '' },
    locations: { type: [manualLocationSchema], default: [] },
    remoteType: { type: String, enum: REMOTE_TYPES, default: 'unknown' },
    salary: {
      min: { type: Number, min: 0, default: null },
      max: { type: Number, min: 0, default: null },
      currency: { type: String, trim: true, uppercase: true, maxlength: 8, default: null },
      period: { type: String, enum: [...SALARY_PERIODS, null], default: null },
      isEstimate: { type: Boolean, default: false },
      rawText: { type: String, trim: true, maxlength: 240, default: '' },
    },
    employmentType: { type: String, enum: EMPLOYMENT_TYPES, default: 'unknown' },
    seniority: { type: String, enum: SENIORITY_LEVELS, default: 'unknown' },
    experience: {
      minYears: { type: Number, min: 0, max: 50, default: null },
      maxYears: { type: Number, min: 0, max: 60, default: null },
    },
    skills: { type: [String], default: [] },
    postedAt: { type: Date, default: null },
    validThrough: { type: Date, default: null },
    status: { type: String, enum: PUBLIC_JOB_STATUSES, default: 'open' },
    source: { type: String, trim: true, maxlength: 80, default: 'manual' },

    // Sensitive text encrypted with per-user DEK ({ v, iv, tag, ct })
    applyUrlEncrypted: { type: encryptedEnvelopeSchema, default: null },
    descriptionEncrypted: { type: encryptedEnvelopeSchema, default: null },
    notesEncrypted: { type: encryptedEnvelopeSchema, default: null },

    schemaVersion: { type: Number, default: 1, min: 1 },
  },
  {
    timestamps: true,
    strict: true,
    autoIndex: false,
  }
);

manualJobSchema.index({ userId: 1, createdAt: -1 });
manualJobSchema.index({ userId: 1, fingerprint: 1 });

export const ManualJob = mongoose.model('ManualJob', manualJobSchema, 'manual_jobs');
