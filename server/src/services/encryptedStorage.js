import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import mongoose from 'mongoose';
import { env } from '../config/env.js';
import { decryptFileBuffer, encryptFileBuffer } from '../utils/encryption.js';
import { ApiError } from '../utils/apiError.js';
import { EncryptedFileBlob } from '../models/EncryptedFileBlob.js';

const SAFE_STORAGE_KEY_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.enc$/i;

function resolveSafePath(storageKey) {
  if (!SAFE_STORAGE_KEY_REGEX.test(storageKey || '')) {
    throw ApiError.badRequest('Invalid encrypted storage reference.', undefined, 'INVALID_STORAGE_KEY');
  }
  const resolved = path.resolve(env.storageDir, storageKey);
  const rootResolved = path.resolve(env.storageDir);
  if (!resolved.startsWith(rootResolved + path.sep)) {
    throw ApiError.forbidden('Invalid storage path.', 'PATH_TRAVERSAL_BLOCKED');
  }
  return resolved;
}

/**
 * Encrypt and persist uploaded resume bytes to local storage (and MongoDB when connected,
 * ensuring files survive Render's ephemeral disk across deploys).
 */
export async function saveEncryptedResumeFile({ buffer, dekBuffer, keyVersion = 'dek1' }) {
  const storageKey = `${crypto.randomUUID()}.enc`;
  const targetPath = resolveSafePath(storageKey);

  const encryptedBuffer = encryptFileBuffer(buffer, dekBuffer, keyVersion);
  let savedToDb = false;

  if (mongoose.connection.readyState === 1) {
    await EncryptedFileBlob.findOneAndUpdate(
      { storageKey },
      { $set: { storageKey, ciphertext: encryptedBuffer } },
      { upsert: true }
    );
    savedToDb = true;
  }

  try {
    await fs.mkdir(env.storageDir, { recursive: true });
    await fs.writeFile(targetPath, encryptedBuffer, { mode: 0o600 });
  } catch (err) {
    if (!savedToDb) throw err;
  }

  return {
    storageKey,
    sizeBytes: buffer.length,
  };
}

/**
 * Read and decrypt a stored encrypted resume file using local disk or MongoDB fallback.
 */
export async function readEncryptedResumeFile({ storageKey, dekBuffer }) {
  const targetPath = resolveSafePath(storageKey);
  let encryptedBuffer;
  try {
    encryptedBuffer = await fs.readFile(targetPath);
  } catch (err) {
    if (err.code !== 'ENOENT') throw err;
    if (mongoose.connection.readyState === 1) {
      const blob = await EncryptedFileBlob.findOne({ storageKey }).lean();
      if (blob?.ciphertext) {
        encryptedBuffer = Buffer.isBuffer(blob.ciphertext)
          ? blob.ciphertext
          : Buffer.from(blob.ciphertext.buffer || blob.ciphertext);
      }
    }
  }

  if (!encryptedBuffer) {
    throw ApiError.notFound('Encrypted resume file not found.');
  }
  return decryptFileBuffer(encryptedBuffer, dekBuffer);
}

/**
 * Delete an encrypted resume file from disk and MongoDB blob store if present.
 */
export async function deleteEncryptedResumeFile(storageKey) {
  if (!storageKey || !SAFE_STORAGE_KEY_REGEX.test(storageKey)) return;
  const targetPath = resolveSafePath(storageKey);
  try {
    await fs.unlink(targetPath);
  } catch (err) {
    if (err.code !== 'ENOENT') throw err;
  }
  if (mongoose.connection.readyState === 1) {
    await EncryptedFileBlob.deleteOne({ storageKey }).catch(() => {});
  }
}
