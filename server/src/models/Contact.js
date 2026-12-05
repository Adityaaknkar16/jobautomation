import mongoose from 'mongoose';

export const CONTACT_RELATIONSHIPS = [
  'recruiter',
  'hiring_manager',
  'referral',
  'peer',
  'alumni',
  'founder',
  'other',
];

export const REFERRAL_STATUSES = [
  'none',
  'identified',
  'requested',
  'agreed',
  'referred',
  'declined',
];

export const OUTREACH_STATUSES = [
  'not_contacted',
  'drafted',
  'sent',
  'replied',
  'meeting_booked',
  'cold',
];

const contactSchema = new mongoose.Schema(
  {
    userId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      required: true,
      index: true,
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
      maxlength: 160,
      default: '',
    },
    relationship: {
      type: String,
      enum: CONTACT_RELATIONSHIPS,
      default: 'recruiter',
    },
    referralStatus: {
      type: String,
      enum: REFERRAL_STATUSES,
      default: 'none',
    },
    outreachStatus: {
      type: String,
      enum: OUTREACH_STATUSES,
      default: 'not_contacted',
    },
    linkedJobIds: {
      type: [{ type: mongoose.Schema.Types.ObjectId, ref: 'Job' }],
      default: [],
    },
    lastContactedAt: {
      type: Date,
      default: null,
    },
    nextFollowUpAt: {
      type: Date,
      default: null,
      index: true,
    },
    followUpIntervalDays: {
      type: Number,
      min: 1,
      max: 90,
      default: 7,
    },
    // DEK-encrypted contact PII & private context
    nameEncrypted: {
      type: String,
      required: true,
    },
    emailEncrypted: {
      type: String,
      default: '',
    },
    phoneEncrypted: {
      type: String,
      default: '',
    },
    linkedinUrlEncrypted: {
      type: String,
      default: '',
    },
    notesEncrypted: {
      type: String,
      default: '',
    },
  },
  { timestamps: true }
);

contactSchema.index({ userId: 1, nextFollowUpAt: 1 });

export const Contact = mongoose.model('Contact', contactSchema);
