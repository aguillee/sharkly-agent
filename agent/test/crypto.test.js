import test from 'node:test';
import assert from 'node:assert/strict';
import { newKey, open, seal, unwrapKey, wrapKey } from '../crypto.js';

test('seal and open round-trip a JSON value', () => {
  const key = newKey();
  const value = { rule: 'un pin de Earthlings por menos de 90 ℏ', n: 3 };
  assert.deepEqual(open(key, seal(key, value, '0.0.1'), '0.0.1'), value);
});

test('sealing the same value twice gives different ciphertext', () => {
  const key = newKey();
  assert.notEqual(seal(key, 'x'), seal(key, 'x'));
});

test('open rejects another key, another account and tampered data', () => {
  const key = newKey();
  const sealed = seal(key, { a: 1 }, '0.0.1');
  assert.throws(() => open(newKey(), sealed, '0.0.1'));
  assert.throws(() => open(key, sealed, '0.0.2'));
  const raw = Buffer.from(sealed, 'base64');
  raw[raw.length - 1] ^= 1;
  assert.throws(() => open(key, raw.toString('base64'), '0.0.1'));
});

test('a wrapped user key only opens for its own account', () => {
  const master = newKey();
  const key = newKey();
  const wrapped = wrapKey(master, '0.0.1', key);
  assert.deepEqual(unwrapKey(master, '0.0.1', wrapped), key);
  assert.throws(() => unwrapKey(master, '0.0.2', wrapped));
});
