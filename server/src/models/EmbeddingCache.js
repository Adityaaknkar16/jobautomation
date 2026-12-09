import mongoose from 'mongoose';

const embeddingCacheSchema = new mongoose.Schema(
  {
    contentHash: { type: String, required: true, unique: true, index: true },
    provider: { type: String, required: true, trim: true },
    model: { type: String, required: true, trim: true },
    vector: { type: [Number], required: true },
  },
  { timestamps: true }
);

export const EmbeddingCache = mongoose.model('EmbeddingCache', embeddingCacheSchema);
