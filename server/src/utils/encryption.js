import crypto from 'node:crypto';
import { env } from '../config/env.js';

const ALGORITHM = 'aes-256-gcm';
const IV_LENGTH = 12;
const PREFIX = 'enc:v1';

/**
 * Generate a random 32-byte per-user data encryption key (DEK).
 */
export function generateDataKey() {
  return crypto.randomBytes(32);
}

/**
 * Encrypt a Buffer or UTF-8 string using AES-256-GCM and tag with a key version.
 * Output format: `enc:v1:<keyVersion>:<ivHex>:<authTagHex>:<cipherTextHex>`
 */
export function encryptWithKey(plaintextOrBuffer, keyBuffer, keyVersion = 'v1') {
  if (!Buffer.isBuffer(keyBuffer) || keyBuffer.length !== 32) {
    throw new Error('AES-256-GCM requires a 32-byte key Buffer.');
  }
  const inputBuffer = Buffer.isBuffer(plaintextOrBuffer)
    ? plaintextOrBuffer
    : Buffer.from(String(plaintextOrBuffer), 'utf8');

  const iv = crypto.randomBytes(IV_LENGTH);
  const cipher = crypto.createCipheriv(ALGORITHM, keyBuffer, iv);
  const encrypted = Buffer.concat([cipher.update(inputBuffer), cipher.final()]);
  const authTag = cipher.getAuthTag();

  return `${PREFIX}:${keyVersion}:${iv.toString('hex')}:${authTag.toString('hex')}:${encrypted.toString('hex')}`;
}

/**
 * Parse envelope ciphertext header and decrypt using the provided key resolver.
 */
export function decryptWithKeyResolver(payload, resolveKeyByVersion) {
  if (typeof payload !== 'string') {
    throw new Error('Ciphertext payload must be a string.');
  }
  const parts = payload.split(':');
  if (parts.length !== 6 || `${parts[0]}:${parts[1]}` !== PREFIX) {
    throw new Error('Unsupported or malformed ciphertext envelope format.');
  }

  const [, , keyVersion, ivHex, tagHex, dataHex] = parts;
  const keyBuffer = resolveKeyByVersion(keyVersion);
  if (!Buffer.isBuffer(keyBuffer) || keyBuffer.length !== 32) {
    throw new Error(`No 32-byte key available for key version "${keyVersion}".`);
  }

  const decipher = crypto.createDecipheriv(ALGORITHM, keyBuffer, Buffer.from(ivHex, 'hex'));
  decipher.setAuthTag(Buffer.from(tagHex, 'hex'));
  return Buffer.concat([decipher.update(Buffer.from(dataHex, 'hex')), decipher.final()]);
}

/**
 * Wrap a user's DEK with the active master KEK.
 */
export function encryptDataKey(
  dekBuffer,
  masterKeys = env.masterKeys,
  activeVersion = env.activeMasterKeyVersion
) {
  const masterKey = masterKeys.get(activeVersion);
  if (!masterKey) {
    throw new Error(`Active master key version "${activeVersion}" not found.`);
  }
  return encryptWithKey(dekBuffer, masterKey, activeVersion);
}

/**
 * Unwrap a user's DEK using whichever master key version encrypted it.
 */
export function decryptDataKey(dataKeyCiphertext, masterKeys = env.masterKeys) {
  return decryptWithKeyResolver(dataKeyCiphertext, (version) => masterKeys.get(version));
}

/**
 * Rotate a wrapped user DEK from an older master key version to a target master key version.
 */
export function rotateMasterWrapping(
  dataKeyCiphertext,
  masterKeys = env.masterKeys,
  targetMasterVersion = env.activeMasterKeyVersion
) {
  const dekBuffer = decryptDataKey(dataKeyCiphertext, masterKeys);
  return {
    dataKeyCiphertext: encryptDataKey(dekBuffer, masterKeys, targetMasterVersion),
    dataKeyVersion: targetMasterVersion,
  };
}

/**
 * Encrypt a sensitive string field using the user's DEK. Empty strings remain empty.
 */
export function encryptField(plaintext, dekBuffer, keyVersion = 'dek1') {
  if (plaintext === undefined || plaintext === null || plaintext === '') {
    return '';
  }
  return encryptWithKey(String(plaintext), dekBuffer, keyVersion);
}

/**
 * Decrypt a sensitive string field using the user's DEK.
 */
export function decryptField(ciphertext, dekBuffer) {
  if (ciphertext === undefined || ciphertext === null || ciphertext === '') {
    return '';
  }
  if (typeof ciphertext === 'string' && !ciphertext.startsWith(`${PREFIX}:`)) {
    throw new Error('Expected encrypted field envelope.');
  }
  return decryptWithKeyResolver(ciphertext, () => dekBuffer).toString('utf8');
}

/**
 * Encrypt a JSON-serializable object with the user's DEK.
 */
export function encryptJsonField(obj, dekBuffer, keyVersion = 'dek1') {
  if (obj === undefined || obj === null) return '';
  return encryptField(JSON.stringify(obj), dekBuffer, keyVersion);
}

/**
 * Decrypt a JSON field with the user's DEK.
 */
export function decryptJsonField(ciphertext, dekBuffer, fallback = null) {
  if (!ciphertext) return fallback;
  const raw = decryptField(ciphertext, dekBuffer);
  return raw ? JSON.parse(raw) : fallback;
}

/**
 * Re-encrypt a ciphertext field during user DEK rotation.
 */
export function rotateFieldCiphertext(ciphertext, oldDek, newDek, newKeyVersion = 'dek2') {
  if (!ciphertext) return '';
  const plainBuffer = decryptWithKeyResolver(ciphertext, () => oldDek);
  return encryptWithKey(plainBuffer, newDek, newKeyVersion);
}

/**
 * Encrypt raw binary file bytes (PDF/DOCX) at rest using user's DEK.
 */
export function encryptFileBuffer(fileBuffer, dekBuffer, keyVersion = 'dek1') {
  const envelope = encryptWithKey(fileBuffer, dekBuffer, keyVersion);
  return Buffer.from(envelope, 'utf8');
}

/**
 * Decrypt encrypted file bytes using user's DEK.
 */
export function decryptFileBuffer(encryptedBuffer, dekBuffer) {
  return decryptWithKeyResolver(encryptedBuffer.toString('utf8'), () => dekBuffer);
}

/**
 * Deterministic HMAC-SHA256 blind index for exact email lookup without storing plaintext emails.
 */
export function computeBlindIndex(value, secret = env.emailHashSecret) {
  const normalized = String(value || '').trim().toLowerCase();
  return crypto.createHmac('sha256', secret).update(normalized).digest('hex');
}

/**
 * Hash opaque tokens (refresh tokens, reset tokens, extension tokens, recovery codes).
 */
export function hashOpaqueToken(rawToken) {
  return crypto.createHash('sha256').update(String(rawToken)).digest('hex');
}

/**
 * Generate a URL-safe random token and its SHA-256 hash.
 */
export function generateOpaqueToken(bytes = 32) {
  const raw = crypto.randomBytes(bytes).toString('base64url');
  return { raw, hash: hashOpaqueToken(raw) };
}

/**
 * Create a short-lived HMAC-signed token for authenticated resume file downloads.
 */
export function signFileDownloadToken({
  userId,
  resumeId,
  ttlSeconds = 60,
  secret = env.fileSigningSecret,
}) {
  const exp = Math.floor(Date.now() / 1000) + ttlSeconds;
  const payload = `${userId}.${resumeId}.${exp}`;
  const sig = crypto.createHmac('sha256', secret).update(payload).digest('hex');
  return { exp, sig };
}

/**
 * Verify a short-lived signed download token in constant time.
 */
export function verifyFileDownloadToken({
  userId,
  resumeId,
  exp,
  sig,
  secret = env.fileSigningSecret,
  nowSeconds = Math.floor(Date.now() / 1000),
}) {
  const expNum = Number(exp);
  if (!sig || !Number.isFinite(expNum) || expNum < nowSeconds) {
    return false;
  }
  const payload = `${userId}.${resumeId}.${expNum}`;
  const expected = crypto.createHmac('sha256', secret).update(payload).digest('hex');
  const sigBuf = Buffer.from(String(sig), 'utf8');
  const expBuf = Buffer.from(expected, 'utf8');
  if (sigBuf.length !== expBuf.length) return false;
  return crypto.timingSafeEqual(sigBuf, expBuf);
}

/**
 * Encrypt plaintext into structured `{ v, iv, tag, ct }` AES-256-GCM envelope.
 */
export function encryptEnvelope(plaintext, dekBuffer, keyVersion = 'dek1') {
  if (plaintext === undefined || plaintext === null || plaintext === '') {
    return null;
  }
  if (!Buffer.isBuffer(dekBuffer) || dekBuffer.length !== 32) {
    throw new Error('AES-256-GCM requires a 32-byte key Buffer.');
  }
  const iv = crypto.randomBytes(IV_LENGTH);
  const cipher = crypto.createCipheriv(ALGORITHM, dekBuffer, iv);
  const encrypted = Buffer.concat([cipher.update(Buffer.from(String(plaintext), 'utf8')), cipher.final()]);
  return {
    v: String(keyVersion || 'dek1'),
    iv: iv.toString('base64'),
    tag: cipher.getAuthTag().toString('base64'),
    ct: encrypted.toString('base64'),
  };
}

/**
 * Decrypt a structured `{ v, iv, tag, ct }` envelope (or legacy `enc:v1:...` string).
 */
export function decryptEnvelope(envelope, dekBuffer) {
  if (!envelope) return '';
  if (typeof envelope === 'string') {
    return decryptField(envelope, dekBuffer);
  }
  if (typeof envelope !== 'object' || !envelope.iv || !envelope.tag || !envelope.ct) {
    return '';
  }
  if (!Buffer.isBuffer(dekBuffer) || dekBuffer.length !== 32) {
    throw new Error('AES-256-GCM requires a 32-byte key Buffer.');
  }
  const decipher = crypto.createDecipheriv(
    ALGORITHM,
    dekBuffer,
    Buffer.from(String(envelope.iv), 'base64')
  );
  decipher.setAuthTag(Buffer.from(String(envelope.tag), 'base64'));
  return Buffer.concat([
    decipher.update(Buffer.from(String(envelope.ct), 'base64')),
    decipher.final(),
  ]).toString('utf8');
}

export function encryptJsonEnvelope(obj, dekBuffer, keyVersion = 'dek1') {
  if (obj === undefined || obj === null) return null;
  return encryptEnvelope(JSON.stringify(obj), dekBuffer, keyVersion);
}

export function decryptJsonEnvelope(envelope, dekBuffer, fallback = null) {
  if (!envelope) return fallback;
  const raw = decryptEnvelope(envelope, dekBuffer);
  return raw ? JSON.parse(raw) : fallback;
}

export function rotateEnvelopeCiphertext(envelope, oldDek, newDek, newKeyVersion = 'dek2') {
  if (!envelope) return null;
  const plain = decryptEnvelope(envelope, oldDek);
  if (plain === '') return null;
  return encryptEnvelope(plain, newDek, newKeyVersion);
}

/**
 * Encrypt an exported user backup JSON payload with a user-chosen passphrase via scrypt + AES-256-GCM.
 */
export function encryptArchiveWithPassphrase(plainObject, passphrase) {
  if (!passphrase || String(passphrase).length < 8) {
    throw new Error('Archive passphrase must be at least 8 characters long.');
  }
  const salt = crypto.randomBytes(16);
  const derivedKey = crypto.scryptSync(String(passphrase), salt, 32, { N: 16384, r: 8, p: 1 });
  const envPayload = encryptEnvelope(JSON.stringify(plainObject), derivedKey, 'backup-v1');
  return {
    format: 'jobpilot-encrypted-archive',
    version: 1,
    kdf: 'scrypt',
    salt: salt.toString('base64'),
    ...envPayload,
    createdAt: new Date().toISOString(),
  };
}

/**
 * Decrypt a passphrase-protected archive exported by `encryptArchiveWithPassphrase`.
 */
export function decryptArchiveWithPassphrase(archiveObj, passphrase) {
  if (!archiveObj || archiveObj.format !== 'jobpilot-encrypted-archive') {
    throw new Error('Invalid JobPilot archive format.');
  }
  const salt = Buffer.from(String(archiveObj.salt || ''), 'base64');
  const derivedKey = crypto.scryptSync(String(passphrase), salt, 32, { N: 16384, r: 8, p: 1 });
  const jsonText = decryptEnvelope(archiveObj, derivedKey);
  return JSON.parse(jsonText);
}
