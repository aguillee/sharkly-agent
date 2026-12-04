import test from 'node:test';
import assert from 'node:assert/strict';
import { createAudit, readEnvelopes } from '../audit.js';
import { newKey, wrapKey } from '../crypto.js';
import { openDb } from '../db.js';

const USER = '0.0.4242';

function setup() {
  const db = openDb(':memory:');
  const masterKey = newKey();
  const topic = [];
  let failing = false;
  const chain = {
    createTopic: async () => '0.0.777',
    submitMessage: async (topicId, message) => {
      assert.equal(topicId, '0.0.777');
      topic.push(message);
      if (failing) throw new Error('timeout after sending');
      return { txId: 'tx', sequence: topic.length };
    },
  };
  for (const account_id of [USER, '0.0.5']) {
    db.insert('users', { account_id, key_wrapped: wrapKey(masterKey, account_id, newKey()), created_at: 0, last_seen_at: 0, prev_seen_at: 0 });
  }
  const audit = createAudit({ db, chain, config: { masterKey } });
  const key = audit.keyOf(db.get('SELECT * FROM users WHERE account_id = ?', USER));
  return { db, audit, topic, key, fail: (v) => (failing = v) };
}

test('what reaches the topic is encrypted, ordered and linked', async () => {
  const { audit, topic, key } = setup();
  audit.record({ accountId: USER, type: 'rule_confirmed', data: { rule: 'un pin barato' } });
  audit.record({ accountId: USER, type: 'study', data: { headline: 'lo compro' } });
  assert.equal(await audit.publishPending(), 2);
  assert.ok(!topic.join('').includes('barato') && !topic.join('').includes(USER));
  const entries = readEnvelopes(topic, key, USER);
  assert.deepEqual(entries.map((e) => [e.type, e.linked]), [['rule_confirmed', true], ['study', true]]);
  assert.equal(entries[0].data.rule, 'un pin barato');
});

test('another key opens nothing and a missing message is noticed', async () => {
  const { audit, topic, key } = setup();
  for (const type of ['a', 'b', 'c']) audit.record({ accountId: USER, type });
  await audit.publishPending();
  assert.ok(readEnvelopes(topic, newKey(), USER).every((e) => e.unreadable));
  assert.deepEqual(readEnvelopes([topic[0], topic[2]], key, USER).map((e) => e.linked), [true, false]);
});

test('a retry after a timeout repeats the same bytes and is read once', async () => {
  const { db, audit, topic, key, fail } = setup();
  audit.record({ accountId: USER, type: 'a' });
  fail(true);
  assert.equal(await audit.publishPending(), 0);
  fail(false);
  assert.equal(await audit.publishPending(), 1);
  assert.equal(topic.length, 2);
  assert.equal(topic[0], topic[1]);
  assert.equal(readEnvelopes(topic, key, USER).length, 1);
  assert.equal(db.get('SELECT COUNT(*) n FROM events WHERE hcs_seq IS NULL').n, 0);
});

test('decisions are not published while money is moving', async () => {
  const { db, audit } = setup();
  const set = (state) => db.run('UPDATE purchases SET state = ?', state);
  db.insert('orders', { id: 'o', account_id: USER, status: 'active', rule_text: '', spec_json: '{}', token: 't', created_at: 0, expires_at: 0 });
  db.insert('studies', { id: 's', order_id: 'o', account_id: USER, token: 't', serial: 1, price_tb: 1, status: 'done', created_at: 0 });
  db.insert('purchases', { id: 'p', study_id: 's', order_id: 'o', account_id: USER, token: 't', serial: 1, price_tb: 1, state: 'buying', created_at: 0, updated_at: 0 });
  audit.record({ accountId: USER, type: 'study' });
  assert.equal(await audit.publishPending(), 0);
  set('delivered');
  assert.equal(await audit.publishPending(), 1);
});
