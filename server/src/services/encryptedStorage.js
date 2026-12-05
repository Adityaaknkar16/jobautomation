import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { env } from '../config/env.js';
import { decryptFileBuffer, encryptFileBuffer } from '../utils/encryption.js';
import { ApiError } from '../utils/apiError.js';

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
 * Encrypt and persist uploaded resume bytes outside any public directory using a randomized filename.
 */
export async function saveEncryptedResumeFile({ buffer, dekBuffer, keyVersion = 'dek1' }) {
  await fs.mkdir(env.storageDir, { recursive: true });
  const storageKey = `${crypto.randomUUID()}.enc`;
  const targetPath = resolveSafePath(storageKey);

  const encryptedBuffer = encryptFileBuffer(buffer, dekBuffer, keyVersion);
  await fs.writeFile(targetPath, encryptedBuffer, { mode: 0o600 });

  return {
    storageKey,
    sizeBytes: buffer.length,
  };
}

/**
 * Read and decrypt a stored encrypted resume file using the user's DEK.
 */
export async function readEncryptedResumeFile({ storageKey, dekBuffer }) {
  const targetPath = resolveSafePath(storageKey);
  let encryptedBuffer;
  try {
    encryptedBuffer = await fs.readFile(targetPath);
  } catch (err) {
    if (err.code === 'ENOENT') {
      throw ApiError.notFound('Encrypted resume file not found.');
    }
    throw err;
  }
  return decryptFileBuffer(encryptedBuffer, dekBuffer);
}

/**
 * Delete an encrypted resume file from disk if present.
 */
export async function deleteEncryptedResumeFile(storageKey) {
  if (!storageKey || !SAFE_STORAGE_KEY_REGEX.test(storageKey)) return;
  const targetPath = resolveSafePath(storageKey);
  try {
    await fs.unlink(targetPath);
  } catch (err) {
    if (err.code !== 'ENOENT') throw err;
  }
}
