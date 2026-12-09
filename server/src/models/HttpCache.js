import mongoose from 'mongoose';

const httpCacheSchema = new mongoose.Schema(
  {
    urlHash: { type: String, required: true, unique: true, index: true },
    url: { type: String, required: true },
    etag: { type: String, default: '' },
    lastModified: { type: String, default: '' },
    lastCheckedAt: { type: Date, default: Date.now },
  },
  { timestamps: true }
);

export const HttpCache = mongoose.model('HttpCache', httpCacheSchema);
