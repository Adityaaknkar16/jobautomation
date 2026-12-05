import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import {
  computeBlindIndex,
  decryptDataKey,
  decryptField,
  decryptFileBuffer,
  decryptJsonField,
  encryptDataKey,
  encryptField,
  encryptFileBuffer,
  encryptJsonField,
  generateDataKey,
  rotateFieldCiphertext,
  rotateMasterWrapping,
  signFileDownloadToken,
  verifyFileDownloadToken,
} from '../src/utils/encryption.js';

describe('envelope encryption and key rotation', () => {
  const k1 = crypto.randomBytes(32);
  const k2 = crypto.randomBytes(32);
  const masterKeys = new Map([
    ['k1', k1],
    ['k2', k2],
  ]);

  it('encrypts and decrypts DEK, string fields, JSON fields, and file buffers round-trip', () => {
    const dek = generateDataKey();
    const wrapped = encryptDataKey(dek, masterKeys, 'k1');
    assert.ok(wrapped.startsWith('enc:v1:k1:'));

    const unwrapped = decryptDataKey(wrapped, masterKeys);
    assert.deepEqual(unwrapped, dek);

    const encText = encryptField('Confidential JD and notes', unwrapped);
    const encText2 = encryptField('Confidential JD and notes', unwrapped);
    assert.notEqual(encText, encText2); // random 12-byte IV
    assert.equal(decryptField(encText, unwrapped), 'Confidential JD and notes');

    const obj = { skills: ['Node.js', 'MongoDB'], ctc: '32 LPA' };
    const encObj = encryptJsonField(obj, unwrapped);
    assert.deepEqual(decryptJsonField(encObj, unwrapped), obj);

    const rawPdf = Buffer.from('%PDF-1.4 sample resume binary bytes');
    const encFile = encryptFileBuffer(rawPdf, unwrapped);
    assert.ok(!encFile.includes('sample resume binary bytes'));
    assert.deepEqual(decryptFileBuffer(encFile, unwrapped), rawPdf);
  });

  it('supports master key rotation and user DEK rotation', () => {
    const dek1 = generateDataKey();
    const wrappedV1 = encryptDataKey(dek1, masterKeys, 'k1');
    assert.ok(wrappedV1.startsWith('enc:v1:k1:'));

    // Rotate master KEK wrapping from k1 -> k2
    const rotatedWrap = rotateMasterWrapping(wrappedV1, masterKeys, 'k2');
    assert.ok(rotatedWrap.dataKeyCiphertext.startsWith('enc:v1:k2:'));
    assert.equal(rotatedWrap.dataKeyVersion, 'k2');
    assert.deepEqual(decryptDataKey(rotatedWrap.dataKeyCiphertext, masterKeys), dek1);

    // Rotate user DEK itself from dek1 -> dek2
    const dek2 = generateDataKey();
    const cipherOld = encryptField('Sensitive Salary Offer 40 LPA', dek1, 'dek1');
    const cipherNew = rotateFieldCiphertext(cipherOld, dek1, dek2, 'dek2');

    assert.ok(cipherNew.startsWith('enc:v1:dek2:'));
    assert.equal(decryptField(cipherNew, dek2), 'Sensitive Salary Offer 40 LPA');
    assert.throws(() => decryptField(cipherNew, dek1));
  });

  it('rejects tampered ciphertexts and creates deterministic HMAC blind indexes', () => {
    const dek = generateDataKey();
    const cipher = encryptField('secret-note', dek);
    const parts = cipher.split(':');
    parts[5] = '00'.repeat(parts[5].length / 2);
    assert.throws(() => decryptField(parts.join(':'), dek));

    const secret = 'test-hmac-secret-key';
    assert.equal(
      computeBlindIndex('  User@Example.COM ', secret),
      computeBlindIndex('user@example.com', secret)
    );
    assert.notEqual(
      computeBlindIndex('a@example.com', secret),
      computeBlindIndex('b@example.com', secret)
    );
  });

  it('signs and verifies short-lived resume download URLs and rejects expired/tampered tokens', () => {
    const secret = 'file-signing-secret';
    const { exp, sig } = signFileDownloadToken({
      userId: 'user123',
      resumeId: 'res456',
      ttlSeconds: 60,
      secret,
    });

    assert.equal(
      verifyFileDownloadToken({ userId: 'user123', resumeId: 'res456', exp, sig, secret }),
      true
    );
    // Wrong user rejected
    assert.equal(
      verifyFileDownloadToken({ userId: 'otherUser', resumeId: 'res456', exp, sig, secret }),
      false
    );
    // Expired rejected
    assert.equal(
      verifyFileDownloadToken({
        userId: 'user123',
        resumeId: 'res456',
        exp,
        sig,
        secret,
        nowSeconds: exp + 5,
      }),
      false
    );
  });
});
