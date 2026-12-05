import test from 'node:test';
import assert from 'node:assert/strict';
import { openDb } from '../db.js';
import { createLedger, PUBLIC_TOPIC_MEMO } from '../ledger.js';

const USER = '0.0.4242';

function setup({ simulated = false } = {}) {
  const db = openDb(':memory:');
  const topic = [];
  const created = [];
  let failing = false;
  const chain = {
    simulated,
    createTopic: async (memo) => (created.push(memo), '0.0.900'),
    submitMessage: async (topicId, message) => {
      assert.equal(topicId, '0.0.900');
      topic.push(message);
      if (failing) throw new Error('timeout after sending');
      return { txId: `tx${topic.length}`, sequence: topic.length };
    },
  };
  db.insert('users', { account_id: USER, key_wrapped: 'k', created_at: 0, last_seen_at: 0, prev_seen_at: 0 });
  const spec = { mode: 'direct', collection: 'Hashly Dragons' };
  db.insert('orders', { id: 'o', account_id: USER, status: 'active', rule_text: 'un dragón barato', spec_json: JSON.stringify(spec), token: '0.0.7', created_at: 0, expires_at: 0 });
  db.insert('studies', { id: 's', order_id: 'o', account_id: USER, token: '0.0.7', serial: 1079, price_tb: 75e8, status: 'done', created_at: 0 });
  db.insert('purchases', { id: 'p', study_id: 's', order_id: 'o', account_id: USER, token: '0.0.7', serial: 1079, price_tb: 75e8, state: 'buying', pull_tx: 'pull1', created_at: 0, updated_at: 1 });
  const ledger = createLedger({ db, chain, now: () => 5 });
  const set = (fields) => db.run(`UPDATE purchases SET ${Object.keys(fields).map((k) => `${k} = ?`).join(', ')} WHERE id = 'p'`, ...Object.values(fields));
  return { db, ledger, topic, created, set, fail: (v) => (failing = v) };
}

test('only finished purchases reach the public topic, once, without the wallet or the order', async () => {
  const { ledger, topic, created, set } = setup();
  assert.equal(await ledger.publishPending(), 0, 'a purchase on its way stays private');
  assert.deepEqual(created, []);
  set({ state: 'delivered', buy_tx: 'buy1', deliver_tx: 'deliver1' });
  assert.equal(await ledger.publishPending(), 1);
  assert.equal(await ledger.publishPending(), 0);
  assert.deepEqual(created, [PUBLIC_TOPIC_MEMO]);
  assert.equal(ledger.topicId(), '0.0.900');
  const entry = JSON.parse(topic[0]);
  assert.equal(entry.type, 'bought');
  assert.deepEqual(entry.nft, { token: '0.0.7', serial: 1079 });
  assert.equal(entry.priceHbar, 75);
  assert.equal(entry.decided, 'by the order');
  assert.deepEqual(entry.tx, { pull: 'pull1', buy: 'buy1', deliver: 'deliver1' });
  assert.ok(!topic[0].includes(USER) && !topic[0].includes('barato'));
});

test('a refund and a later purchase of the same NFT are two entries', async () => {
  const { ledger, topic, set } = setup();
  set({ state: 'refunded', refund_tx: 'refund1' });
  await ledger.publishPending();
  set({ state: 'delivered', tries: 2, refund_tx: null, pull_tx: 'pull2', buy_tx: 'buy2', deliver_tx: 'deliver2' });
  await ledger.publishPending();
  assert.deepEqual(topic.map((m) => [JSON.parse(m).type, JSON.parse(m).try]), [['refunded', 1], ['bought', 2]]);
  assert.equal(JSON.parse(topic[0]).tx.refund, 'refund1');
});

test('a retry after a timeout sends the same bytes', async () => {
  const { db, ledger, topic, set, fail } = setup();
  set({ state: 'delivered' });
  fail(true);
  await assert.rejects(ledger.publishPending());
  fail(false);
  assert.equal(await ledger.publishPending(), 1);
  assert.equal(topic.length, 2);
  assert.equal(topic[0], topic[1]);
  assert.equal(db.get('SELECT COUNT(*) n FROM public_record WHERE hcs_seq IS NULL').n, 0);
});

test('a simulation writes nothing on Hedera', async () => {
  const { ledger, topic, created, set } = setup({ simulated: true });
  set({ state: 'delivered' });
  assert.equal(await ledger.publishPending(), 0);
  assert.deepEqual([topic, created, ledger.topicId()], [[], [], null]);
});
