import mongoose from 'mongoose';

export const OFFER_STATUSES = ['evaluating', 'negotiating', 'accepted', 'declined', 'expired'];
export const OFFER_REMOTE_POLICIES = ['remote', 'hybrid', 'onsite'];

const offerSchema = new mongoose.Schema(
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
      required: true,
      trim: true,
      maxlength: 200,
    },
    location: {
      type: String,
      trim: true,
      maxlength: 160,
      default: '',
    },
    remotePolicy: {
      type: String,
      enum: OFFER_REMOTE_POLICIES,
      default: 'hybrid',
    },
    currency: {
      type: String,
      trim: true,
      uppercase: true,
      maxlength: 10,
      default: 'INR',
    },
    status: {
      type: String,
      enum: OFFER_STATUSES,
      default: 'evaluating',
    },
    decisionDeadline: {
      type: Date,
      default: null,
    },
    compensationEncrypted: {
      type: String,
      required: true,
    },
  },
  { timestamps: true }
);

offerSchema.index({ userId: 1, createdAt: -1 });

export const Offer = mongoose.model('Offer', offerSchema);
