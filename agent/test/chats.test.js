import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createChats, titleOf } from '../chats.js';
import { openDb } from '../db.js';

const ID = '11111111-2222-3333-4444-555555555555';
const OTHER = '66666666-7777-8888-9999-000000000000';
const talk = [{ role: 'user', text: 'Vende mi dragón 1079 a 120' }, { role: 'assistant', text: 'Lo pongo a 120 HBAR.' }];

test('a chat is kept per account and comes back with the same conversation', () => {
  let at = 1_000;
  const chats = createChats({ db: openDb(':memory:'), now: () => at });
  chats.save('0.0.1', ID, { conversation: talk });
  at = 2_000;
  chats.save('0.0.1', OTHER, { conversation: [{ role: 'user', text: 'floor of Wild Tigers?' }] });
  assert.deepEqual(chats.list('0.0.1').map((c) => c.id), [OTHER, ID]);
  assert.deepEqual(chats.get('0.0.1', ID).conversation, talk);
  assert.equal(chats.get('0.0.1', ID).title, 'Vende mi dragón 1079 a 120');
  assert.deepEqual(chats.list('0.0.2'), []);
  assert.throws(() => chats.get('0.0.2', ID), /not here/);
  assert.throws(() => chats.save('0.0.2', ID, { conversation: talk }), /not valid/);
  assert.equal(chats.remove('0.0.2', ID), false);
  assert.equal(chats.remove('0.0.1', ID), true);
  assert.deepEqual(chats.list('0.0.1').map((c) => c.id), [OTHER]);
});

test('a chat must be a real conversation with a valid id', () => {
  const chats = createChats({ db: openDb(':memory:') });
  assert.throws(() => chats.save('0.0.1', 'x', { conversation: talk }), /not valid/);
  assert.throws(() => chats.save('0.0.1', ID, { conversation: [] }), /not valid/);
  assert.throws(() => chats.save('0.0.1', ID, { conversation: [{ role: 'system', text: 'x' }] }), /not valid/);
});

test('the title is the first thing the person wrote, kept short', () => {
  assert.equal(titleOf([{ role: 'user', text: '' , images: ['a'] }]), 'A photo');
  assert.equal(titleOf([{ role: 'user', text: 'a'.repeat(80) }]).length, 58);
});

test('a chat keeps the name the person gave it, and an empty name goes back to the first message', () => {
  const db = openDb(':memory:');
  const chats = createChats({ db });
  const id = '11111111-2222-3333-4444-555555555555';
  chats.save('0.0.1', id, { conversation: [{ role: 'user', text: 'floor of dragons' }] });
  assert.equal(chats.rename('0.0.1', id, '  Dragones  ').title, 'Dragones');
  chats.save('0.0.1', id, { conversation: [{ role: 'user', text: 'floor of dragons' }, { role: 'assistant', text: '145' }, { role: 'user', text: 'ok' }] });
  assert.equal(chats.list('0.0.1')[0].title, 'Dragones');
  assert.throws(() => chats.rename('0.0.2', id, 'x'), /not here/);
  assert.equal(chats.rename('0.0.1', id, '').title, 'floor of dragons');
});

test('orders from before chats were remembered join the chat where they were written', () => {
  const db = openDb(':memory:');
  const chats = createChats({ db });
  const id = '11111111-2222-3333-4444-555555555555';
  chats.save('0.0.1', id, { conversation: [{ role: 'user', text: 'dentro de 1 hora  quiero el dragón más barato' }, { role: 'assistant', text: 'ok' }] });
  for (const account of ['0.0.1', '0.0.2']) db.insert('users', { account_id: account, key_wrapped: 'x', created_at: 0, last_seen_at: 0, prev_seen_at: 0 });
  const order = (oid, account, rule, status = 'active') =>
    db.insert('orders', { id: oid, account_id: account, status, rule_text: rule, spec_json: '{}', token: '0.0.5', created_at: 0, expires_at: 1 });
  order('a', '0.0.1', 'dentro de 1 hora quiero el dragón más barato');
  order('b', '0.0.2', 'dentro de 1 hora quiero el dragón más barato');
  order('c', '0.0.1', 'otra cosa');
  order('d', '0.0.1', 'dentro de 1 hora quiero el dragón más barato', 'draft');
  assert.equal(chats.linkOrders(), 1);
  assert.deepEqual(db.all('SELECT id, chat_id FROM orders ORDER BY id').map((o) => [o.id, o.chat_id]), [['a', id], ['b', null], ['c', null], ['d', null]]);
});
