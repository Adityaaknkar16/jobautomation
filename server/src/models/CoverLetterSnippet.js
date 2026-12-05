import mongoose from 'mongoose';

const coverLetterSnippetSchema = new mongoose.Schema(
  {
    userId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      required: true,
      index: true,
    },
    title: {
      type: String,
      required: true,
      trim: true,
      maxlength: 140,
    },
    tags: {
      type: [String],
      default: [],
    },
    contentEncrypted: {
      type: String,
      required: true,
    },
    usageCount: {
      type: Number,
      default: 0,
    },
  },
  { timestamps: true }
);

export const CoverLetterSnippet = mongoose.model('CoverLetterSnippet', coverLetterSnippetSchema);
