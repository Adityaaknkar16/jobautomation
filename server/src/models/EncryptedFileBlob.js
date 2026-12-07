import mongoose from 'mongoose';

const encryptedFileBlobSchema = new mongoose.Schema(
  {
    storageKey: {
      type: String,
      required: true,
      unique: true,
      index: true,
    },
    ciphertext: {
      type: Buffer,
      required: true,
    },
  },
  { timestamps: true }
);

export const EncryptedFileBlob = mongoose.model('EncryptedFileBlob', encryptedFileBlobSchema);
