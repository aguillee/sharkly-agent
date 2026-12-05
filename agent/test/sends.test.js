import test from 'node:test';
import assert from 'node:assert/strict';
import { createSends, planSends } from '../sends.js';

const ME = '0.0.1001';
const FRIEND = '0.0.2002';
const NEW = '0.0.3003';
const NOW = Date.parse('2026-12-05T12:00:00Z');
const nft = (serial, token = '0.0.500') => ({ token, serial, collection: 'Shipmunk', name: `Shipmunk #${serial}`, image: 'x.png', listed: serial === 3 });
const owned = [nft(1), nft(2), nft(3), nft(7, '0.0.600')];
const plainToken = { type: 'NON_FUNGIBLE_UNIQUE', custom_fees: { royalty_fees: [{ amount: { numerator: 5, denominator: 100 } }] } };
const fallbackToken = { type: 'NON_FUNGIBLE_UNIQUE', custom_fees: { royalty_fees: [{ fallback_fee: { amount: 100 } }] } };

const mirror = {
  getAccount: async (id) => (id === '0.0.9999' ? null : { account: id }),
  getToken: async (token) => (token === '0.0.600' ? fallbackToken : plainToken),
  canReceive: async (to) => to === FRIEND,
};
const plan = (wanted) => planSends({ mirror, owned, accountId: ME, wanted, now: NOW });
const want = (serial, to, extra = {}) => ({ token: '0.0.500', serial, to, how: 'transfer', at: null, ...extra });

test('a send goes as a transfer when the receiver can hold it, and as an airdrop when not', async () => {
  const [toFriend, toNew] = await plan([want(1, FRIEND), want(2, NEW)]);
  assert.equal(toFriend.how, 'transfer');
  assert.equal(toNew.how, 'airdrop');
  assert.equal(toNew.receiverReady, false);
  assert.equal(toNew.problem, null);
});

test('only NFTs in the wallet, once each, and the person can ask for an airdrop', async () => {
  const sends = await plan([want(1, FRIEND, { how: 'airdrop' }), want(1, FRIEND), want(99, FRIEND), want(3, FRIEND)]);
  assert.deepEqual(sends.map((s) => [s.serial, s.how]), [[1, 'airdrop'], [3, 'transfer']]);
  assert.equal(sends[1].listed, true);
});

test('a fallback royalty only goes as an airdrop, where the sender pays it', async () => {
  const [send] = await plan([{ token: '0.0.600', serial: 7, to: FRIEND, how: 'transfer', at: null }]);
  assert.equal(send.how, 'airdrop');
  assert.equal(send.fallbackFee, true);
});

test('a bad receiver says why instead of failing in the wallet', async () => {
  const sends = await plan([want(1, 'my friend'), want(2, ME), { ...want(3, '0.0.9999') }]);
  assert.deepEqual(sends.map((s) => s.problem), ['not_an_account', 'same_wallet', 'no_such_account']);
  assert.ok(sends.every((s) => s.problemText));
});

test('a date becomes a Hedera scheduled transfer, within 61 days and only if it will work', async () => {
  const inTwoDays = new Date(NOW + 2 * 86_400_000).toISOString();
  const [later, notReady, tooFar, fallback] = await plan([
    want(1, FRIEND, { at: inTwoDays }),
    want(2, NEW, { at: inTwoDays }),
    want(3, FRIEND, { at: new Date(NOW + 70 * 86_400_000).toISOString() }),
    { token: '0.0.600', serial: 7, to: FRIEND, how: 'transfer', at: inTwoDays },
  ]);
  const [soon] = await planSends({ mirror, owned: [nft(5)], accountId: ME, wanted: [want(5, FRIEND, { at: new Date(NOW + 60_000).toISOString() })], now: NOW });
  assert.equal(later.how, 'scheduled');
  assert.equal(later.at, Date.parse(inTwoDays));
  assert.equal(notReady.problem, 'schedule_not_associated');
  assert.equal(tooFar.problem, 'too_far');
  assert.equal(fallback.problem, 'schedule_fallback');
  const [fiveMinutes] = await planSends({ mirror, owned: [nft(6)], accountId: ME, wanted: [want(6, FRIEND, { at: new Date(NOW + 5 * 60_000).toISOString() })], now: NOW });
  assert.equal(fiveMinutes.how, 'scheduled');
  // A minute from now is simply now.
  assert.equal(soon.how, 'transfer');
  assert.equal(soon.at, null);
});

test('a send is written down only after Hedera shows it went through', async () => {
  const events = [];
  let result = 'SUCCESS';
  const sends = createSends({ mirror: { getTransactionResult: async () => result }, audit: { record: (e) => events.push(e) }, wait: async () => {} });
  const items = [{ token: '0.0.500', serial: 1, to: FRIEND }, { token: '0.0.500', serial: 2, to: NEW }];
  await assert.rejects(sends.record(ME, { txId: '0.0.9@1.2', how: 'transfer', items }), /not from your wallet/);
  assert.deepEqual(await sends.record(ME, { txId: `${ME}@1.2`, how: 'airdrop', items }), { done: true, tx: `${ME}@1.2` });
  assert.deepEqual(events.map((e) => [e.type, e.data.serial, e.data.to]), [['nft_airdropped', 1, FRIEND], ['nft_airdropped', 2, NEW]]);
  result = 'INSUFFICIENT_PAYER_BALANCE';
  await assert.rejects(sends.record(ME, { txId: `${ME}@1.3`, how: 'transfer', items }), /Nothing was sent/);
  assert.equal(events.length, 2);
});

test('the memo goes with each send, cut to the 100 bytes Hedera takes', async () => {
  const [send] = await plan([want(1, FRIEND, { memo: '  Test   sharkly ' })]);
  assert.equal(send.memo, 'Test sharkly');
  const [long] = await plan([want(2, FRIEND, { memo: 'ñ'.repeat(80) })]);
  assert.equal(new TextEncoder().encode(long.memo).length, 100);
});

test('a time without its offset, or one already past, is never sent now by surprise', async () => {
  const [noOffset, past] = await plan([
    want(1, FRIEND, { at: '2026-12-05T12:05:00' }),
    want(2, FRIEND, { at: new Date(NOW - 10 * 60_000).toISOString() }),
  ]);
  assert.equal(noOffset.problem, 'bad_date');
  assert.equal(past.problem, 'in_the_past');
});
