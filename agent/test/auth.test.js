import test from 'node:test';
import assert from 'node:assert/strict';
import { PrivateKey } from '@hiero-ledger/sdk';
import { proto } from '@hiero-ledger/proto';
import { createAuth } from '../auth.js';
import { openDb } from '../db.js';
import { newKey } from '../crypto.js';

const ACCOUNT = '0.0.4242';

/** Signs like a wallet does over WalletConnect. */
function walletSign(key, message) {
  const signature = key.sign(Buffer.from(`\x19Hedera Signed Message:\n${message.length}${message}`));
  const map = proto.SignatureMap.create({ sigPair: [key.publicKey._toProtobufSignature(signature)] });
  return Buffer.from(proto.SignatureMap.encode(map).finish()).toString('base64');
}

function setup(key = PrivateKey.generateED25519(), type = 'ED25519') {
  let time = 1_000_000;
  const db = openDb(':memory:');
  const auth = createAuth({
    db,
    now: () => time,
    config: { publicUrl: 'https://sharkly.test', network: 'mainnet', masterKey: newKey() },
    mirror: { getAccount: async () => ({ key: { _type: type, key: key.publicKey.toStringRaw() } }) },
  });
  return { auth, db, key, advance: (ms) => (time += ms) };
}

for (const [name, key, type] of [
  ['ED25519', PrivateKey.generateED25519(), 'ED25519'],
  ['ECDSA', PrivateKey.generateECDSA(), 'ECDSA_SECP256K1'],
]) {
  test(`a valid ${name} signature opens a session`, async () => {
    const { auth } = setup(key, type);
    const { nonce, message } = auth.createChallenge(ACCOUNT);
    assert.match(message, /Site: sharkly.test/);
    const { token } = await auth.login({ nonce, signatureMap: walletSign(key, message) });
    assert.equal(auth.authenticate(token), ACCOUNT);
    auth.logout(token);
    assert.equal(auth.authenticate(token), null);
  });
}

test('a signature from another key is rejected and burns the nonce', async () => {
  const { auth, key } = setup();
  const { nonce, message } = auth.createChallenge(ACCOUNT);
  const forged = walletSign(PrivateKey.generateED25519(), message);
  await assert.rejects(auth.login({ nonce, signatureMap: forged }), /does not match/);
  await assert.rejects(auth.login({ nonce, signatureMap: walletSign(key, message) }), /expired/);
});

test('challenges cannot be replayed and expire', async () => {
  const { auth, key, advance } = setup();
  const first = auth.createChallenge(ACCOUNT);
  const signatureMap = walletSign(key, first.message);
  await auth.login({ nonce: first.nonce, signatureMap });
  await assert.rejects(auth.login({ nonce: first.nonce, signatureMap }), /expired/);

  const second = auth.createChallenge(ACCOUNT);
  advance(6 * 60_000);
  await assert.rejects(auth.login({ nonce: second.nonce, signatureMap: walletSign(key, second.message) }), /expired/);
});

test('multi-signature accounts get a clear message', async () => {
  const { auth, key } = setup(undefined, 'ProtobufEncoded');
  const { nonce, message } = auth.createChallenge(ACCOUNT);
  await assert.rejects(auth.login({ nonce, signatureMap: walletSign(key, message) }), /multi-signature/);
});

test('returning after a while starts a new visit', async () => {
  const { auth, db, key, advance } = setup();
  const { nonce, message } = auth.createChallenge(ACCOUNT);
  const { token } = await auth.login({ nonce, signatureMap: walletSign(key, message) });
  const firstSeen = db.get('SELECT last_seen_at AS t FROM users').t;
  advance(3_600_000);
  auth.authenticate(token);
  assert.equal(db.get('SELECT prev_seen_at AS t FROM users').t, firstSeen);
});

test('malformed accounts and tokens are refused', () => {
  const { auth } = setup();
  for (const bad of ['', '0.0.0', '0.0.1/../2', null, '0.0.1?x=1']) assert.throws(() => auth.createChallenge(bad));
  assert.equal(auth.authenticate('nope'), null);
});
