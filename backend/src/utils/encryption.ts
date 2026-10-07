import { randomBytes, createCipheriv, createDecipheriv, createHmac, hkdfSync } from 'node:crypto';
import { getConfig } from '../config/index.js';

const ALGORITHM = 'aes-256-gcm';
const IV_LENGTH = 12;
const AUTH_TAG_LENGTH = 16;

function getKey(): Buffer {
  return Buffer.from(getConfig().encryptionKey, 'hex');
}

export function encrypt(plaintext: string): string {
  const iv = randomBytes(IV_LENGTH);
  const cipher = createCipheriv(ALGORITHM, getKey(), iv);

  const encrypted = Buffer.concat([
    cipher.update(plaintext, 'utf8'),
    cipher.final(),
  ]);
  const authTag = cipher.getAuthTag();

  return Buffer.concat([iv, authTag, encrypted]).toString('base64');
}

export function decrypt(ciphertext: string): string {
  const data = Buffer.from(ciphertext, 'base64');

  const iv = data.subarray(0, IV_LENGTH);
  const authTag = data.subarray(IV_LENGTH, IV_LENGTH + AUTH_TAG_LENGTH);
  const encrypted = data.subarray(IV_LENGTH + AUTH_TAG_LENGTH);

  const decipher = createDecipheriv(ALGORITHM, getKey(), iv);
  decipher.setAuthTag(authTag);

  return Buffer.concat([
    decipher.update(encrypted),
    decipher.final(),
  ]).toString('utf8');
}

const FINGERPRINT_INFO = 'reviewdoo:gemini-key-fingerprint:v1';

/**
 * Derive a dedicated MAC subkey from ENCRYPTION_KEY via HKDF so the AES key
 * is never reused directly as an HMAC key.
 */
function fingerprintKey(): Buffer {
  return Buffer.from(
    hkdfSync('sha256', getKey(), Buffer.alloc(0), FINGERPRINT_INFO, 32),
  );
}

/**
 * Deterministic, non-reversible fingerprint of a secret (hex HMAC-SHA256 over
 * the trimmed value). Used to detect duplicate Gemini keys, since AES-GCM
 * ciphertexts use a random IV and cannot be compared.
 */
export function keyFingerprint(value: string): string {
  return createHmac('sha256', fingerprintKey())
    .update(value.trim(), 'utf8')
    .digest('hex');
}
