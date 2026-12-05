import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter, once } from 'node:events';
import { createApp, readTopic } from '../app.js';
import { createAudit } from '../audit.js';
import { newKey, sha256, wrapKey } from '../crypto.js';
import { createAuth } from '../auth.js';
import { openDb } from '../db.js';
import { createWatch } from '../watch.js';

async function setup(t, extra = {}, deps = {}) {
  const db = openDb(':memory:');
  const bus = new EventEmitter();
  const config = {
    network: 'mainnet', publicUrl: 'http://localhost:3000', agentAccountId: '0.0.1001', dryRun: true, pollMs: 15_000, model: 'm',
    masterKey: newKey(), walletConnectProjectId: 'p', limits: { perPurchaseTinybar: 2e10, perDayTinybar: 3e10, activeOrdersPerUser: 2 },
    ...extra,
  };
  const scans = [];
  const spec = { token: '0.0.7', collection: 'Pins', maxPriceTinybar: 9e9, quantity: 1, traits: [], expiresAt: Date.now() + 1e9 };
  const mirror = { getAllowance: async () => ({ remaining: 2e10, balance: 1e10, usable: 1e10 }), canReceive: async () => true };
  const audit = createAudit({ db, config, bus });
  const watch = createWatch({ db, market: {}, bus, config });
  const app = createApp({
    watch,
    showcase: async () => [{ token: '0.0.7', name: 'Pins', image: 'ipfs://x', floor: 9 }],
    db, bus, config, mirror, audit,
    auth: createAuth({ db, mirror, config }),
    rules: { interpret: async (c) => (c.at(-1).text === 'vague' ? { status: 'question', message: '?' } : { status: 'ready', message: 'ok', spec }) },
    engine: { status: { lastPollAt: null }, scanNow: (o) => scans.push(o.id) },
    pictures: async (source) => (source.includes('lost') ? null : { type: 'image/webp', data: Buffer.from('x') }),
    traitShapes: { get: async ({ value }) => (value === 'Gold' ? Buffer.from('png') : null) },
    ...deps,
  });
  const server = app.listen(0);
  await once(server, 'listening');
  t.after(() => { server.closeAllConnections(); server.close(); });
  const session = (accountId) => {
    db.insert('users', { account_id: accountId, key_wrapped: wrapKey(config.masterKey, accountId, newKey()), created_at: 0, last_seen_at: Date.now(), prev_seen_at: 0 });
    db.insert('sessions', { token_hash: sha256(`token-${accountId}`), account_id: accountId, expires_at: Date.now() + 1e6 });
    return async (path, body, headers = {}) => {
      const res = await fetch(`http://localhost:${server.address().port}/api${path}`, {
        method: body === undefined ? 'GET' : 'POST',
        headers: { cookie: `sharkly_session=token-${accountId}`, 'content-type': 'application/json', ...headers },
        body: body === undefined ? undefined : JSON.stringify(body),
      });
      return { status: res.status, body: await res.json() };
    };
  };
  return { db, watch, scans, session, port: server.address().port };
}

const say = (text) => ({ conversation: [{ role: 'user', text }] });

test('without a session there is only login and public settings', async (t) => {
  const { port } = await setup(t);
  const get = (path) => fetch(`http://localhost:${port}/api${path}`).then((r) => r.status);
  assert.equal(await get('/config'), 200);
  assert.equal(await get('/showcase'), 200);
  for (const path of ['/me', '/orders', '/orders/x', '/live', '/watch', '/audit/key', '/audit/verify', '/trait-shape', `/picture/${'a'.repeat(43)}`]) assert.equal(await get(path), 401, path);
});

test('while sign-in is closed nobody gets in, not even with an old session', async (t) => {
  const { session, port } = await setup(t, { signInOpen: false });
  const call = session('0.0.42');
  assert.equal((await call('/config')).body.signInOpen, false);
  assert.equal((await call('/me')).status, 403);
  assert.equal((await call('/orders/interpret', say('x'))).status, 403);
  const res = await fetch(`http://localhost:${port}/api/auth/challenge`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{"accountId":"0.0.42"}' });
  assert.equal(res.status, 403);
});

test('photos are accepted in the chat, within limits', async (t) => {
  const { session } = await setup(t);
  const call = session('0.0.42');
  const send = (images, text = '') => call('/orders/interpret', { conversation: [{ role: 'user', text, images }] }).then((r) => r.status);
  const photo = { type: 'image/jpeg', data: 'A'.repeat(800_000) };
  assert.equal(await send([photo]), 200);
  assert.equal(await send([]), 400);
  assert.equal(await send([{ ...photo, type: 'image/svg+xml' }]), 400);
  assert.equal(await send([{ ...photo, data: 'https://example.com' }]), 400);
  assert.equal(await send([{ ...photo, data: 'A'.repeat(1_400_001) }]), 400);
  assert.equal(await send(Array(5).fill({ ...photo, data: 'AAAA' })), 400);
});

test('nothing runs until the user confirms, and only once', async (t) => {
  const { scans, session } = await setup(t);
  const call = session('0.0.42');
  assert.equal((await call('/orders/interpret', say('vague'))).body.status, 'question');
  const draft = (await call('/orders/interpret', say('a pin under 90'))).body.order;
  assert.equal(draft.status, 'draft');
  assert.deepEqual(scans, []);
  assert.equal((await call('/orders')).body.orders.length, 0);
  assert.equal((await call(`/orders/${draft.id}/confirm`, {})).body.order.status, 'active');
  assert.deepEqual(scans, [draft.id]);
  assert.equal((await call(`/orders/${draft.id}/confirm`, {})).status, 409);
  const detail = (await call(`/orders/${draft.id}`)).body;
  assert.equal(detail.events[0].type, 'rule_confirmed');
  assert.equal(detail.order.spec.maxPriceHbar, 90);
});

test('"whatever it costs" pays at most today\'s price plus a quarter, and asks when nothing fits', async (t) => {
  const spec = { token: '0.0.7', collection: 'Pins', maxPriceTinybar: null, quantity: 2, traits: [], expiresAt: Date.now() + 1e9 };
  let listings = [1, 2, 3].map((serial, i) => ({ token: '0.0.7', serial, priceTinybar: [40e8, 10e8, 500e8][i] }));
  const { session } = await setup(t, {}, {
    rules: { interpret: async () => ({ status: 'ready', message: 'ok', spec }) },
    market: { getListings: async () => listings },
  });
  const call = session('0.0.42');
  const draft = (await call('/orders/interpret', say('two pins, any price'))).body.order;
  assert.equal(draft.capHbar, 50);
  assert.equal((await call(`/orders/${draft.id}/confirm`, {})).body.order.spec.maxPriceHbar, 50);
  listings = [];
  const empty = (await call('/orders/interpret', say('two pins, any price'))).body.order;
  assert.equal(empty.capHbar, null);
  assert.equal((await call(`/orders/${empty.id}/confirm`, {})).status, 409);
});

test('the person can change who decides before confirming, within reason', async (t) => {
  const { db, session } = await setup(t);
  const call = session('0.0.42');
  const draft = (await call('/orders/interpret', say('x'))).body.order;
  assert.equal(draft.canBuyDirectly, true);
  assert.equal((await call(`/orders/${draft.id}/confirm`, { mode: 'whatever' })).status, 400);
  assert.equal((await call(`/orders/${draft.id}/confirm`, { mode: 'direct' })).body.order.spec.mode, 'direct');
  const other = (await call('/orders/interpret', say('x'))).body.order;
  db.run(`UPDATE orders SET spec_json = json_set(spec_json, '$.preferences', 'a pretty one') WHERE id = ?`, other.id);
  assert.equal((await call(`/orders/${other.id}/confirm`, { mode: 'direct' })).status, 409);
  assert.equal((await call(`/orders/${other.id}/confirm`, { mode: 'study' })).body.order.spec.mode, 'study');
});

test('every look at the market is counted, also when nobody is connected', async (t) => {
  const { watch, session } = await setup(t);
  await watch.checked([]);
  await watch.checked([{ type: 'listed', token: '0.0.7', serial: 3, name: 'Pin #3', priceTinybar: 5e8, at: 1_800_000_000 }]);
  const { hours, sinceVisit, recent, everyMs } = (await session('0.0.42')('/watch')).body;
  assert.equal(hours.length, 24);
  assert.deepEqual([hours.at(-1).checks, hours.at(-1).events], [2, 1]);
  assert.deepEqual(sinceVisit, { checks: 2, events: 1 });
  assert.equal(recent[0].priceHbar, 5);
  assert.equal(everyMs, 15_000);
  assert.equal(watch.eventsIn('0.0.7', Date.now()), 1);
});

test('a wallet cannot see or touch the orders of another one', async (t) => {
  const { session } = await setup(t);
  const [alice, bob] = [session('0.0.42'), session('0.0.43')];
  const { order } = (await alice('/orders/interpret', say('x'))).body;
  assert.equal((await bob(`/orders/${order.id}/confirm`, {})).status, 404);
  await alice(`/orders/${order.id}/confirm`, {});
  assert.equal((await bob(`/orders/${order.id}`)).status, 404);
  assert.equal((await bob(`/orders/${order.id}/cancel`, {})).status, 404);
  assert.notEqual((await alice('/audit/key')).body.key, (await bob('/audit/key')).body.key);
});

test('changing a rule replaces the order, and the number of open orders is limited', async (t) => {
  const { session } = await setup(t);
  const call = session('0.0.42');
  const create = async (body = {}) => {
    const { order } = (await call('/orders/interpret', say('x'))).body;
    return { id: order.id, ...(await call(`/orders/${order.id}/confirm`, body)) };
  };
  const first = await create();
  await create();
  assert.equal((await create()).status, 409);
  assert.equal((await create({ replaces: first.id })).status, 200);
  assert.equal((await call(`/orders/${first.id}`)).body.order.status, 'cancelled');
});

test('changing an order goes back to its chat with the same conditions, and saving it ends the old one', async (t) => {
  const { session } = await setup(t);
  const call = session('0.0.42');
  const { order } = (await call('/orders/interpret', say('x'))).body;
  const confirmed = (await call(`/orders/${order.id}/confirm`, { chatId: 'chat-1' })).body.order;
  assert.equal(confirmed.chatId, 'chat-1');
  const { order: draft } = (await call(`/orders/${order.id}/redraft`, {})).body;
  assert.equal(draft.status, 'draft');
  assert.equal(draft.chatId, 'chat-1');
  assert.deepEqual(draft.spec, confirmed.spec);
  assert.equal((await session('0.0.43')(`/orders/${order.id}/redraft`, {})).status, 404);
  assert.equal((await call(`/orders/${draft.id}/confirm`, { replaces: order.id, chatId: 'chat-1' })).status, 200);
  assert.equal((await call(`/orders/${order.id}`)).body.order.status, 'cancelled');
  assert.equal((await call(`/orders/${order.id}/redraft`, {})).status, 409);
});

test('a changed order keeps counting what the old one bought', async (t) => {
  const { db, session } = await setup(t);
  const call = session('0.0.42');
  const { order } = (await call('/orders/interpret', say('x'))).body;
  await call(`/orders/${order.id}/confirm`, {});
  db.insert('studies', { id: 's1', order_id: order.id, account_id: '0.0.42', token: '0.0.7', serial: 1, price_tb: 1e8, status: 'done', created_at: 0 });
  db.insert('purchases', { id: 'p1', study_id: 's1', order_id: order.id, account_id: '0.0.42', token: '0.0.7', serial: 1, price_tb: 1e8, state: 'delivered', created_at: 0, updated_at: 0 });
  const { order: draft } = (await call(`/orders/${order.id}/redraft`, {})).body;
  const res = await call(`/orders/${draft.id}/confirm`, { replaces: order.id });
  assert.equal(res.status, 409);
  assert.match(res.body.error, /already bought 1/);
});

test('pause, resume and the emergency stop', async (t) => {
  const { db, session } = await setup(t);
  const call = session('0.0.42');
  const { order } = (await call('/orders/interpret', say('x'))).body;
  await call(`/orders/${order.id}/confirm`, {});
  assert.equal((await call(`/orders/${order.id}/pause`, {})).body.order.status, 'paused');
  assert.equal((await call(`/orders/${order.id}/pause`, {})).status, 409);
  assert.equal((await call(`/orders/${order.id}/resume`, {})).body.order.status, 'active');
  await call('/stop', {});
  assert.equal(db.get('SELECT stopped FROM users').stopped, 1);
  assert.equal((await call('/me')).body.stopped, true);
});

test('requests from other sites and malformed rules are refused', async (t) => {
  const { session } = await setup(t);
  const call = session('0.0.42');
  assert.equal((await call('/stop', {}, { origin: 'https://evil.example' })).status, 403);
  for (const body of [{}, say(''), say('x'.repeat(1001)), { conversation: [{ role: 'assistant', text: 'x' }] }]) {
    assert.equal((await call('/orders/interpret', body)).status, 400);
  }
});

test('a topic with chunked messages is read back whole', async () => {
  const text = 'ñ'.repeat(900);
  const bytes = Buffer.from(text);
  const tx = { account_id: '0.0.1', transaction_valid_start: '1.1' };
  const chunk = (number, part) => ({ sequence_number: number + 1, message: part.toString('base64'), chunk_info: { number, total: 2, initial_transaction_id: tx } });
  const page = [
    { sequence_number: 1, message: Buffer.from('hi').toString('base64'), chunk_info: null },
    chunk(1, bytes.subarray(0, 1023)),
    chunk(2, bytes.subarray(1023)),
  ];
  assert.deepEqual(await readTopic({ getTopicMessages: async () => page }, '0.0.1'), ['hi', text]);
});

test('deleting an order stops it and takes it out of the list, with its history kept', async (t) => {
  const { session, db } = await setup(t);
  const [me, other] = [session('0.0.42'), session('0.0.43')];
  const { order } = (await me('/orders/interpret', say('a pin'))).body;
  await me(`/orders/${order.id}/confirm`, {});
  assert.equal((await other(`/orders/${order.id}/delete`, {})).status, 404);
  assert.equal((await me(`/orders/${order.id}/delete`, {})).status, 200);
  assert.deepEqual((await me('/orders')).body.orders, []);
  assert.equal(db.get('SELECT status FROM orders').status, 'cancelled');
  assert.ok(db.get(`SELECT COUNT(*) n FROM events WHERE type = 'order_cancelled'`).n);
});

test('the shape of a trait and the small pictures are served as images', async (t) => {
  const { session, port } = await setup(t);
  session('0.0.42');
  const get = (path) => fetch(`http://localhost:${port}/api${path}`, { headers: { cookie: 'sharkly_session=token-0.0.42' } });
  const shape = await get('/trait-shape?token=0.0.7&type=Edition&value=Gold');
  assert.equal(shape.headers.get('content-type'), 'image/png');
  assert.equal((await get('/trait-shape?token=0.0.7&type=Edition&value=Wood')).status, 404);
  assert.equal((await get('/trait-shape?token=x&type=Edition&value=Gold')).status, 400);
  assert.equal((await get(`/picture/${'a'.repeat(43)}?width=480`)).headers.get('content-type'), 'image/webp');
  assert.equal((await get(`/picture/${'a'.repeat(43)}?width=5000`)).status, 400);
  assert.equal((await get('/picture/short?width=480')).status, 400);
});
