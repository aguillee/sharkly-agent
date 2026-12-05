import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { createAudit } from '../audit.js';
import { createDryRunChain } from '../chain.js';
import { newKey, wrapKey } from '../crypto.js';
import { openDb } from '../db.js';
import { createEngine } from '../engine.js';
import { hbarToTinybar } from '../hbar.js';
import { createPurchases } from '../purchases.js';
import { createWatch } from '../watch.js';

const TOKEN = '0.0.1236771';
const T0 = 1_800_000_000_000;
const listed = (serial, hbar, extra = {}) => ({
  type: 'listed', token: TOKEN, serial, name: `#${serial}`, priceTinybar: hbarToTinybar(hbar), seller: '0.0.9', at: T0 / 1000, ...extra,
});

function setup({ verdict = 'buy', listings = [], users = ['0.0.42'], spec: specExtra = {}, study } = {}) {
  let time = T0;
  let events = [];
  const db = openDb(':memory:');
  const masterKey = newKey();
  const bus = new EventEmitter();
  const studied = [];
  const config = {
    masterKey, pollMs: 1, agentAccountId: '0.0.1001',
    limits: { perPurchaseTinybar: hbarToTinybar(200), perDayTinybar: hbarToTinybar(300), studiesPerUserDay: 5, studiesPerDay: 50 },
  };
  const market = {
    getEventsSince: async () => ({ events, complete: true }),
    getListings: async () => listings,
    getListingOf: async (token, serial) => [...listings, ...events].findLast((l) => l.serial === serial) ?? null,
    getNft: async (token, serial) => ({ serial, image: null, attributes: [{ type: 'Edition', value: serial % 2 ? 'Gold' : 'Classic' }], rarityRank: serial }),
  };
  const analyst = {
    study: study ?? (async ({ listing, onStep }) => {
      studied.push(listing.serial);
      onStep({ tool: 'get_nft', why: 'w', input: {} });
      return { verdict, valueLowHbar: 150, valueHighHbar: 180, confidencePercent: 90, headline: 'h', findings: [], risks: [], usage: {} };
    }),
  };
  const chain = createDryRunChain();
  const now = () => time;
  const audit = createAudit({ db, chain, config, bus, now });
  const purchases = createPurchases({ db, chain, mirror: { canReceive: async () => true }, market, audit, config, now });
  const engine = createEngine({ db, market, analyst, purchases, audit, watch: createWatch({ db, market, bus, config, now }), bus, config, now });
  const spec = {
    token: TOKEN, collection: 'Pins', maxPriceTinybar: hbarToTinybar(100), quantity: 1, traits: [], maxRarityRank: null,
    minDiscountPercent: 10, expiresAt: T0 + 30 * 86_400_000, ...specExtra,
  };
  users.forEach((account_id, i) => {
    db.insert('users', { account_id, key_wrapped: wrapKey(masterKey, account_id, newKey()), created_at: 0, last_seen_at: 0, prev_seen_at: 0 });
    db.insert('orders', {
      id: `order-${i}`, account_id, status: 'active', rule_text: 'r', spec_json: JSON.stringify(spec), token: TOKEN,
      created_at: T0, confirmed_at: T0 + i, expires_at: spec.expiresAt,
    });
  });
  return {
    db, engine, studied, config,
    emit: (...e) => (events = e),
    advance: (ms) => (time += ms),
    run: async () => { await engine.tick(); await engine.idle(); await engine.tick(); await engine.idle(); },
    types: () => db.all('SELECT type FROM events ORDER BY id').map((e) => e.type),
    order: () => db.get('SELECT * FROM orders'),
    count: (table, where = '1=1') => db.get(`SELECT COUNT(*) n FROM ${table} WHERE ${where}`).n,
  };
}

test('a new listing that fits is studied, bought and recorded', async () => {
  const s = setup();
  s.emit(listed(7, 90));
  await s.run();
  assert.deepEqual(s.studied, [7]);
  assert.equal(s.order().status, 'completed');
  assert.ok(['study', 'funds_received', 'nft_bought', 'nft_delivered', 'order_completed'].every((t) => s.types().includes(t)));
  assert.equal(s.count('events', 'hcs_seq IS NULL'), 0);
});

test('a direct order buys what meets the conditions, without asking the AI', async () => {
  const s = setup({ verdict: 'skip', spec: { mode: 'direct', minDiscountPercent: 0, traits: [{ type: 'Edition', values: ['Gold'] }] } });
  s.config.limits.studiesPerUserDay = 0;
  s.emit(listed(2, 50), listed(3, 101), listed(7, 100));
  await s.run();
  assert.deepEqual(s.studied, []);
  assert.equal(s.order().status, 'completed');
  assert.equal(s.db.get('SELECT serial FROM purchases').serial, 7);
  const match = JSON.parse(s.db.get(`SELECT data_json FROM events WHERE type = 'match'`).data_json);
  assert.deepEqual(match.wantedTraits, [{ type: 'Edition', values: ['Gold'], matches: true }]);
  assert.equal(match.maxPriceHbar, 100);
});

test('a direct order takes the cheapest ones already for sale', async () => {
  const s = setup({ listings: [50, 60, 70, 120].map((h, i) => listed(i + 1, h)), spec: { mode: 'direct', quantity: 2 } });
  await s.run();
  assert.deepEqual(s.db.all('SELECT serial FROM purchases ORDER BY created_at, rowid').map((p) => p.serial), [1, 2]);
});

test('an order for one NFT ignores the rest of the collection', async () => {
  const s = setup({ listings: [listed(1, 10)], spec: { mode: 'direct', serials: [7] } });
  await s.run();
  s.emit(listed(5, 20), listed(7, 90));
  await s.run();
  assert.deepEqual(s.db.all('SELECT serial FROM purchases').map((p) => p.serial), [7]);
  assert.ok(!s.types().includes('listing_discarded'));
});

test('listings that do not fit never reach the AI', async () => {
  const s = setup({ spec: { traits: [{ type: 'Edition', values: ['Gold'] }] } });
  s.emit(listed(1, 101), listed(2, 50), listed(3, 50, { token: '0.0.5' }), listed(5, 50, { priceTinybar: null }), listed(7, 50, { type: 'sold' }));
  await s.run();
  assert.deepEqual(s.studied, []);
});

test('a new listing that does not fit is shown with its reason, once', async () => {
  const s = setup({ spec: { traits: [{ type: 'Edition', values: ['Gold'] }] } });
  s.emit(listed(1, 101), listed(2, 50), listed(3, 50, { token: '0.0.5' }));
  await s.run();
  s.emit(listed(2, 50, { at: T0 / 1000 + 9 }));
  await s.run();
  const shown = s.db.all(`SELECT data_json FROM events WHERE type = 'listing_discarded' ORDER BY id`).map((e) => JSON.parse(e.data_json));
  assert.deepEqual(shown.map((d) => [d.serial, d.reason]), [[1, 'too_expensive'], [2, 'traits_do_not_match']]);
  assert.equal(shown[0].maxPriceHbar, 100);
  assert.deepEqual(shown[1].trait, { type: 'Edition', wanted: ['Gold'], has: 'Classic' });
});

test('the same listing is studied once, and again only if its price changes', async () => {
  const s = setup({ verdict: 'skip' });
  s.emit(listed(7, 90));
  await s.run();
  s.emit(listed(7, 90, { at: T0 / 1000 + 5 }));
  await s.run();
  assert.equal(s.studied.length, 1);
  s.emit(listed(7, 80, { type: 'price_changed', at: T0 / 1000 + 9 }));
  await s.run();
  assert.equal(s.studied.length, 2);
  assert.equal(s.count('purchases'), 0);
});

test('a new order first looks at what is already for sale, cheapest first', async () => {
  const s = setup({ verdict: 'skip', listings: [50, 60, 70, 80, 120].map((h, i) => listed(i + 1, h)) });
  await s.run();
  assert.deepEqual(s.studied, [1, 2, 3]);
  const scan = JSON.parse(s.db.get(`SELECT data_json FROM events WHERE type = 'scan'`).data_json);
  assert.equal(scan.listings, 5);
  assert.equal(scan.withinPrice, 4);
});

test('a paused order, a stopped user and an expired order do nothing', async () => {
  const paused = setup();
  paused.db.run(`UPDATE orders SET status = 'paused'`);
  const stopped = setup();
  stopped.db.run('UPDATE users SET stopped = 1');
  const expired = setup();
  expired.advance(31 * 86_400_000);
  for (const s of [paused, stopped, expired]) {
    s.emit(listed(7, 90));
    await s.run();
    assert.deepEqual(s.studied, []);
  }
  assert.equal(expired.order().status, 'expired');
});

test('stopping while the AI is thinking cancels the purchase', async () => {
  let s;
  s = setup({
    study: async () => {
      s.db.run('UPDATE users SET stopped = 1');
      return { verdict: 'buy', valueLowHbar: 150, valueHighHbar: 180, confidencePercent: 90, usage: {} };
    },
  });
  s.emit(listed(7, 90));
  await s.run();
  assert.equal(s.count('purchases'), 0);
  assert.ok(s.types().includes('purchase_cancelled'));
});

test('the daily study limit protects the AI budget and tells the user', async () => {
  const s = setup({ verdict: 'skip', spec: { quantity: 10 } });
  s.emit(...Array.from({ length: 9 }, (_, i) => listed(i + 1, 90)));
  await s.run();
  assert.equal(s.studied.length, 5);
  assert.equal(s.order().status_note, 'study_limit');
  assert.equal(s.types().filter((t) => t === 'order_waiting').length, 1);
});

test('a failed study does not stop the agent and is tried again later', async () => {
  let calls = 0;
  const s = setup({
    listings: [listed(7, 90)],
    study: async () => {
      if (++calls === 1) throw new Error('API down');
      return { verdict: 'buy', valueLowHbar: 150, valueHighHbar: 180, confidencePercent: 90, usage: {} };
    },
  });
  await s.run();
  assert.equal(s.count('purchases'), 0);
  s.advance(31 * 60_000);
  await s.run();
  assert.equal(s.order().status, 'completed');
});

test('the cursor survives a restart and each user keeps a separate history', async () => {
  const s = setup({ users: ['0.0.42', '0.0.43'], verdict: 'skip' });
  s.emit(listed(7, 90, { at: T0 / 1000 + 60 }));
  await s.run();
  assert.equal(Number(s.db.getKv('events_cursor')), T0 / 1000 + 60);
  assert.equal(s.studied.length, 2);
  assert.equal(s.count('events', `account_id = '0.0.43' AND type = 'study'`), 1);
});

test('a new listing is bought even when SentX has not published its event yet', async () => {
  const listings = [listed(1, 149)];
  const s = setup({ listings, spec: { mode: 'direct', minDiscountPercent: 0 } });
  await s.run();
  assert.equal(s.count('purchases'), 0);
  listings.unshift(listed(7, 75));
  await s.run();
  assert.equal(s.db.get('SELECT serial FROM purchases').serial, 7);
  assert.equal(s.order().status, 'completed');
  // The event arrives later and changes nothing.
  s.emit(listed(7, 75));
  await s.run();
  assert.equal(s.count('purchases'), 1);
});

test('a direct order does not wait for a study of another order', async () => {
  let finish;
  const s = setup({ study: () => new Promise((resolve) => (finish = () => resolve({ verdict: 'skip', valueLowHbar: 1, valueHighHbar: 2, confidencePercent: 90, headline: 'h', findings: [], risks: [], usage: {} }))) });
  const { spec_json, ...order } = s.order();
  s.db.insert('orders', { ...order, id: 'direct', spec_json: JSON.stringify({ ...JSON.parse(spec_json), mode: 'direct', minDiscountPercent: 0 }) });
  s.emit(listed(7, 90));
  await s.engine.tick();
  for (let i = 0; i < 50 && !s.count('purchases'); i++) await new Promise((r) => setTimeout(r, 5));
  assert.equal(s.db.get('SELECT order_id FROM purchases').order_id, 'direct');
  finish();
  await s.engine.idle();
});
