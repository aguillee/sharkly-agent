import test from 'node:test';
import assert from 'node:assert/strict';
import { openDb } from '../db.js';
import { createPurchases } from '../purchases.js';
import { createDryRunChain } from '../chain.js';
import { hbarToTinybar } from '../hbar.js';

const USER = '0.0.4242';
const PRICE = hbarToTinybar(90);

function setup({ chain: overrides = {}, allowance = hbarToTinybar(500), agentBalance = hbarToTinybar(50), listingPrice = PRICE, quantity = 1, seller = null, listingSeller = '0.0.50' } = {}) {
  let time = 1_800_000_000_000;
  const db = openDb(':memory:');
  const sent = [];
  const outcomes = {};
  const op = (kind) => async (args) => ({
    txId: `${kind}-tx`,
    saleCode: kind === 'sale' ? 'code' : undefined,
    submit: async () => {
      sent.push({ kind, args, state: db.get('SELECT state FROM purchases').state });
      return kind in outcomes ? outcomes[kind] : 'SUCCESS';
    },
  });
  const chain = {
    ...createDryRunChain(),
    simulated: false,
    preparePull: op('pull'),
    prepareSale: op('sale'),
    prepareDelivery: op('delivery'),
    prepareRefund: op('refund'),
    outcome: async () => null,
    ...overrides,
  };
  const events = [];
  const limits = { perPurchaseTinybar: hbarToTinybar(200), perDayTinybar: hbarToTinybar(300) };
  const deps = {
    db, chain, wait: async () => {},
    now: () => time,
    config: { limits, agentAccountId: '0.0.1001' },
    mirror: { getAllowance: async () => ({ usable: allowance }), getBalanceTinybar: async () => agentBalance, canReceive: async () => true },
    market: { getListingOf: async () => (listingPrice === null ? null : { priceTinybar: listingPrice, seller: listingSeller }) },
    audit: { record: (e) => events.push(e) },
  };
  db.insert('users', { account_id: USER, key_wrapped: 'x', created_at: 0, last_seen_at: 0, prev_seen_at: 0 });
  db.insert('orders', {
    id: 'o1', account_id: USER, status: 'active', rule_text: 'r', spec_json: JSON.stringify({ quantity, seller }),
    token: '0.0.1', created_at: 0, expires_at: time + 1e9,
  });
  const purchases = createPurchases(deps);
  const order = () => db.get(`SELECT * FROM orders WHERE id = 'o1'`);
  let n = 0;
  const start = () => {
    const study = { id: `s${++n}`, order_id: 'o1', account_id: USER, token: '0.0.1', serial: n, price_tb: PRICE, status: 'done', created_at: time };
    db.insert('studies', study);
    return purchases.create({ order: order(), study });
  };
  return { db, chain, purchases, sent, outcomes, events, order, start, deps, advance: (ms) => (time += ms), types: () => events.map((e) => e.type) };
}

test('the happy path pulls, buys, delivers and completes the order', async () => {
  const s = setup();
  const p = await s.purchases.run(s.start());
  assert.equal(p.state, 'delivered');
  assert.deepEqual(s.sent.map((x) => x.kind), ['pull', 'sale', 'delivery']);
  assert.ok(s.sent.every((x) => x.args.priceTinybar === PRICE && x.args.user === USER));
  // Each transaction id was already saved when the transaction was sent.
  assert.deepEqual(s.sent.map((x) => x.state), ['pulling', 'buying', 'delivering']);
  assert.equal(s.order().status, 'completed');
  assert.deepEqual(s.types(), ['funds_received', 'nft_bought', 'nft_delivered', 'order_completed']);
});

test('if the listing changed, no money moves', async () => {
  for (const listingPrice of [null, PRICE - 1, PRICE + 1]) {
    const s = setup({ listingPrice });
    assert.equal((await s.purchases.run(s.start())).state, 'failed');
    assert.deepEqual(s.sent, []);
  }
});

test('no money moves if the seller is not the one asked for', async () => {
  for (const s of [setup({ seller: '0.0.961733' })]) {
    assert.equal((await s.purchases.run(s.start())).state, 'failed');
    assert.deepEqual(s.sent, []);
  }
  const same = setup({ seller: '0.0.50' });
  assert.equal((await same.purchases.run(same.start())).state, 'delivered');
});

test('if the pull fails, nothing else happens', async () => {
  const s = setup();
  s.outcomes.pull = 'AMOUNT_EXCEEDS_ALLOWANCE';
  assert.equal((await s.purchases.run(s.start())).state, 'failed');
  assert.deepEqual(s.sent.map((x) => x.kind), ['pull']);
});

test('a failed sale is refunded in full', async () => {
  const s = setup();
  s.outcomes.sale = 'SPENDER_DOES_NOT_HAVE_ALLOWANCE';
  const p = await s.purchases.run(s.start());
  assert.equal(p.state, 'refunded');
  assert.deepEqual(s.sent.map((x) => x.kind), ['pull', 'sale', 'refund']);
  assert.equal(s.sent[2].args.priceTinybar, PRICE);
});

test('a sale refused before signing is refunded too', async () => {
  const s = setup({ chain: { prepareSale: async () => { throw new Error('SentX transaction refused'); } } });
  assert.equal((await s.purchases.run(s.start())).state, 'refunded');
});

test('SentX sees the balance late: the sale waits instead of giving up', async () => {
  let calls = 0;
  const s = setup({ chain: { prepareSale: async () => {
    if (++calls < 4) throw new Error('SentX rejected the purchase: Not enough balance to make purchase.');
    return { txId: 'sale-tx', saleCode: 'code', submit: async () => 'SUCCESS' };
  } } });
  assert.equal((await s.purchases.run(s.start())).state, 'delivered');
  assert.equal(calls, 4);
});

test('a refunded purchase can be tried again, three times at most', async () => {
  const s = setup({ chain: { prepareSale: async () => { throw new Error('SentX is down'); } } });
  const id = s.start();
  for (let i = 1; i <= 3; i++) {
    assert.equal((await s.purchases.run(id)).state, 'refunded');
    const again = s.purchases.retryable(s.db.get('SELECT study_id FROM purchases').study_id);
    assert.equal(Boolean(again), i < 3);
    if (again) s.purchases.restart(again);
  }
});

test('an unknown outcome waits for the mirror node and never repeats a payment', async () => {
  for (const [kind, column, state] of [['pull', 'pull_tx', 'pulling'], ['sale', 'buy_tx', 'buying'], ['delivery', 'deliver_tx', 'delivering'], ['refund', 'refund_tx', 'refunding']]) {
    const s = setup();
    s.outcomes[kind] = null;
    if (kind === 'refund') s.outcomes.sale = 'FAILED';
    const id = s.start();
    assert.equal((await s.purchases.run(id)).state, state);
    await s.purchases.run(id);
    await s.purchases.run(id);
    assert.equal(s.sent.filter((x) => x.kind === kind).length, 1, `${kind} was sent more than once`);
    assert.ok(s.db.get('SELECT * FROM purchases')[column]);
    // After a restart, a new instance finishes the job with what the mirror node says.
    s.chain.outcome = async (tx) => (tx === `${kind}-tx` ? 'SUCCESS' : null);
    const reborn = createPurchases(s.deps);
    assert.equal(reborn.openPurchases().length, 1);
    assert.equal((await reborn.run(id)).state, kind === 'refund' ? 'refunded' : 'delivered');
    assert.equal(s.sent.filter((x) => x.kind === kind).length, 1);
  }
});

test('a stop or a paused order before the pull moves no money at all', async () => {
  for (const sql of ['UPDATE users SET stopped = 1', `UPDATE orders SET status = 'paused'`]) {
    const s = setup();
    const id = s.start();
    s.db.run(sql);
    assert.equal((await s.purchases.run(id)).state, 'failed');
    assert.deepEqual(s.sent, []);
  }
});

test('a network hiccup before the pull is tried again instead of giving the NFT up', async () => {
  const s = setup();
  let fails = 1;
  s.deps.market.getListingOf = async () => { if (fails-- > 0) throw new Error('timeout'); return { priceTinybar: PRICE, seller: '0.0.50' }; };
  const id = s.start();
  assert.equal((await s.purchases.run(id)).state, 'created');
  s.advance(60_000);
  assert.equal((await s.purchases.run(id)).state, 'delivered');
});

test('stopping the agent between the pull and the sale refunds the money', async () => {
  const s = setup();
  s.outcomes.pull = null;
  const id = s.start();
  await s.purchases.run(id);
  s.db.run('UPDATE users SET stopped = 1');
  s.chain.outcome = async () => 'SUCCESS';
  assert.equal((await s.purchases.run(id)).state, 'refunded');
  assert.equal(s.sent.some((x) => x.kind === 'sale'), false);
});

test('a sale that never reached consensus is refunded', async () => {
  const s = setup();
  s.outcomes.sale = null;
  const id = s.start();
  await s.purchases.run(id);
  s.chain.outcome = async () => 'NOT_EXECUTED';
  assert.equal((await s.purchases.run(id)).state, 'refunded');
});

test('a failed delivery keeps the NFT safe and retries later', async () => {
  const s = setup();
  s.outcomes.delivery = 'ACCOUNT_FROZEN_FOR_TOKEN';
  const id = s.start();
  assert.equal((await s.purchases.run(id)).state, 'bought');
  assert.equal(s.sent.filter((x) => x.kind === 'delivery').length, 1);
  assert.equal(s.sent.filter((x) => x.kind === 'refund').length, 0);
  s.outcomes.delivery = 'SUCCESS';
  await s.purchases.run(id);
  assert.equal(s.sent.filter((x) => x.kind === 'delivery').length, 1, 'it must wait before retrying');
  s.advance(120_000);
  assert.equal((await s.purchases.run(id)).state, 'delivered');
});

test('limits stop a purchase before it starts', async () => {
  const check = (s, price = PRICE) => s.purchases.blockedBy(s.order(), price);
  assert.equal(await check(setup()), null);
  assert.equal(await check(setup(), hbarToTinybar(201)), 'purchase_limit');
  assert.equal(await check(setup({ allowance: PRICE - 1 })), 'allowance_too_low');
  assert.equal(await check(setup({ agentBalance: hbarToTinybar(2) })), 'agent_needs_hbar');

  const filled = setup();
  await filled.purchases.run(filled.start());
  assert.equal(await check(filled), 'order_filled');

  const busy = setup({ quantity: 10 });
  for (let i = 0; i < 3; i++) await busy.purchases.run(busy.start());
  assert.equal(await check(busy), 'daily_limit');
  busy.advance(86_400_001);
  assert.equal(await check(busy), null);
});
