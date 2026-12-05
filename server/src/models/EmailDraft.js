import mongoose from 'mongoose';

export const DRAFT_KINDS = ['cold_email', 'cover_letter', 'recruiter_message', 'follow_up'];

const emailDraftSchema = new mongoose.Schema(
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
      index: true,
    },
    kind: {
      type: String,
      enum: DRAFT_KINDS,
      required: true,
      default: 'cold_email',
    },
    style: {
      type: String,
      trim: true,
      default: 'concise',
    },
    language: {
      type: String,
      trim: true,
      default: 'en',
    },
    recipientNameEncrypted: { type: String, default: '' },
    recipientEmailEncrypted: { type: String, default: '' },
    subjectEncrypted: { type: String, default: '' },
    bodyEncrypted: { type: String, required: true },
    status: {
      type: String,
      enum: ['draft', 'approved', 'opened_mailto', 'sent'],
      default: 'draft',
    },
    provider: { type: String, default: '' },
    model: { type: String, default: '' },
  },
  { timestamps: true }
);

export const EmailDraft = mongoose.model('EmailDraft', emailDraftSchema);
