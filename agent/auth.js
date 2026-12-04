// Wallet login: the user signs a one-time message and we check it against the
// public key that the mirror node reports for their account. No transaction,
// no password, no personal data.

import { randomBytes } from 'node:crypto';
import { PublicKey } from '@hiero-ledger/sdk';
import { proto } from '@hiero-ledger/proto';
import { newKey, sha256, wrapKey } from './crypto.js';

const NONCE_MS = 5 * 60_000;
const SESSION_MS = 30 * 24 * 3_600_000;
const VISIT_GAP_MS = 30 * 60_000;

export class AuthError extends Error {}

export const isAccountId = (value) => typeof value === 'string' && /^0\.0\.[1-9]\d{0,11}$/.test(value);

/** Prefix that wallets add before signing (HIP-820), so it can never be a transaction. */
const signedBytes = (message) => Buffer.from(`\x19Hedera Signed Message:\n${message.length}${message}`);

export function toPublicKey(key) {
  if (key?._type === 'ED25519') return PublicKey.fromStringED25519(key.key);
  if (key?._type === 'ECDSA_SECP256K1') return PublicKey.fromStringECDSA(key.key);
  throw new AuthError('This account uses a multi-signature or contract key, which Sharkly does not support yet.');
}

export function verifyWalletSignature({ message, signatureMap, publicKey }) {
  try {
    const { sigPair } = proto.SignatureMap.decode(Buffer.from(signatureMap, 'base64'));
    return sigPair.some((pair) => {
      const signature = pair.ed25519?.length ? pair.ed25519 : pair.ECDSASecp256k1;
      return Boolean(signature?.length) && publicKey.verify(signedBytes(message), signature);
    });
  } catch {
    return false;
  }
}

export function createAuth({ db, mirror, config, now = Date.now }) {
  return {
    createChallenge(accountId) {
      if (!isAccountId(accountId)) throw new AuthError('Invalid Hedera account.');
      db.run('DELETE FROM login_nonces WHERE expires_at < ?', now());
      const nonce = randomBytes(16).toString('hex');
      const message = [
        'Sign in to Sharkly',
        `Site: ${new URL(config.publicUrl).host}`,
        `Account: ${accountId}`,
        `Network: ${config.network}`,
        `Nonce: ${nonce}`,
        'This only proves the account is yours. It moves no funds.',
      ].join('\n');
      db.insert('login_nonces', { nonce, account_id: accountId, message, expires_at: now() + NONCE_MS });
      return { nonce, message };
    },

    /** Checks the signature, creates the user on first login and returns a session token. */
    async login({ nonce, signatureMap }) {
      const challenge = db.get('SELECT * FROM login_nonces WHERE nonce = ?', String(nonce ?? ''));
      // Single use: it is spent even when the signature turns out to be wrong.
      if (challenge) db.run('DELETE FROM login_nonces WHERE nonce = ?', challenge.nonce);
      if (!challenge || challenge.expires_at < now()) {
        throw new AuthError('The login request expired. Connect again.');
      }
      const account = await mirror.getAccount(challenge.account_id);
      if (!account || account.deleted) throw new AuthError('That account does not exist on this network.');
      const ok = verifyWalletSignature({
        message: challenge.message,
        signatureMap: String(signatureMap ?? ''),
        publicKey: toPublicKey(account.key),
      });
      if (!ok) throw new AuthError('The signature does not match that account.');

      const accountId = challenge.account_id;
      const token = randomBytes(32).toString('base64url');
      db.tx(() => {
        const t = now();
        if (!db.get('SELECT 1 FROM users WHERE account_id = ?', accountId)) {
          db.insert('users', {
            account_id: accountId,
            key_wrapped: wrapKey(config.masterKey, accountId, newKey()),
            created_at: t,
            last_seen_at: t,
            prev_seen_at: t,
          });
        }
        db.run('DELETE FROM sessions WHERE expires_at < ?', t);
        db.insert('sessions', { token_hash: sha256(token), account_id: accountId, expires_at: t + SESSION_MS });
      });
      return { token, accountId, maxAgeMs: SESSION_MS };
    },

    /** Returns the account of a valid session and keeps track of separate visits. */
    authenticate(token) {
      if (!token) return null;
      const t = now();
      const row = db.get(
        `SELECT u.* FROM sessions s JOIN users u USING (account_id) WHERE s.token_hash = ? AND s.expires_at > ?`,
        sha256(token),
        t,
      );
      if (!row) return null;
      if (t - row.last_seen_at > VISIT_GAP_MS) {
        db.run('UPDATE users SET prev_seen_at = last_seen_at, last_seen_at = ? WHERE account_id = ?', t, row.account_id);
      } else {
        db.run('UPDATE users SET last_seen_at = ? WHERE account_id = ?', t, row.account_id);
      }
      return row.account_id;
    },

    logout: (token) => token && db.run('DELETE FROM sessions WHERE token_hash = ?', sha256(token)),
  };
}
