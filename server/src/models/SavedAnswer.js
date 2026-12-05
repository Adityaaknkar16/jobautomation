import mongoose from 'mongoose';

const savedAnswerSchema = new mongoose.Schema(
  {
    userId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      required: true,
      index: true,
    },
    keywordEncrypted: {
      type: String,
      required: true,
    },
    aliasesEncrypted: {
      type: String,
      default: '',
    },
    answerEncrypted: {
      type: String,
      required: true,
    },
    category: {
      type: String,
      trim: true,
      default: 'general',
    },
  },
  { timestamps: true }
);

export const SavedAnswer = mongoose.model('SavedAnswer', savedAnswerSchema);
