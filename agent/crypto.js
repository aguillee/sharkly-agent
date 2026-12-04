// Encryption of the user history.
//
// Each user has a random 256-bit key. It encrypts what Sharkly writes on their
// HCS topic, and it is stored wrapped with the server MASTER_KEY, so a leaked
// database backup alone does not open anybody's history.

import { createCipheriv, createDecipheriv, createHash, randomBytes } from 'node:crypto';

const ALG = 'aes-256-gcm';

export const newKey = () => randomBytes(32);
export const sha256 = (data) => createHash('sha256').update(data).digest('hex');

/** Encrypts a JSON value. `aad` ties the ciphertext to a context, e.g. the account id. */
export function seal(key, value, aad = '') {
  const nonce = randomBytes(12);
  const cipher = createCipheriv(ALG, key, nonce);
  cipher.setAAD(Buffer.from(aad));
  const body = Buffer.concat([cipher.update(JSON.stringify(value), 'utf8'), cipher.final()]);
  return Buffer.concat([nonce, cipher.getAuthTag(), body]).toString('base64');
}

/** Opens what `seal` produced. Throws if the key, the context or the data do not match. */
export function open(key, sealed, aad = '') {
  const raw = Buffer.from(sealed, 'base64');
  if (raw.length < 29) throw new Error('Ciphertext too short');
  const decipher = createDecipheriv(ALG, key, raw.subarray(0, 12));
  decipher.setAAD(Buffer.from(aad));
  decipher.setAuthTag(raw.subarray(12, 28));
  const body = Buffer.concat([decipher.update(raw.subarray(28)), decipher.final()]);
  return JSON.parse(body.toString('utf8'));
}

export const wrapKey = (masterKey, accountId, key) => seal(masterKey, key.toString('hex'), `key:${accountId}`);
export const unwrapKey = (masterKey, accountId, wrapped) =>
  Buffer.from(open(masterKey, wrapped, `key:${accountId}`), 'hex');
