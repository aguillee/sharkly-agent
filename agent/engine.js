// The watcher. One market-wide query serves every user, and code checks each listing
// against the confirmed orders. A direct order buys what fits. The others send it to
// the AI first, and only approved studies reach a purchase.

import { randomUUID } from 'node:crypto';
import { decide } from './analyst.js';
import { explainLookup } from './explain.js';
import { quickReject, traitReject } from './filter.js';
import { sameTrait } from './traits.js';
import { maxToHbar, overMax, tinybarToHbar } from './hbar.js';
import { createSpend } from './spend.js';

const CURSOR = 'events_cursor';
const DAY_MS = 86_400_000;
/** SentX can publish an event a little late, so every query looks back a bit. */
const OVERLAP_S = 120;
/** After a long stop, the scan of current listings replaces the old events. */
const MAX_CATCH_UP_S = 24 * 3600;
/** How far back the list of movements goes the first time. */
const SEED_S = 12 * 3600;
/** Repeats the scan of current listings, in case an event was missed. */
const RESCAN_MS = 30 * 60_000;
/** How many of the cheapest matching listings a scan sends to study. */
const SCAN_CANDIDATES = 3;
/** How many of the cheapest listings the first scan writes down. */
const SCAN_SHOWN = 6;
/** Reasons worth telling: the NFT was in the right collection and did not fit. */
const DISCARDED = ['too_expensive', 'not_hbar', 'traits_do_not_match', 'not_rare_enough', 'unknown_traits'];
const DISCARDED_PER_DAY = 100;

export function createEngine({ db, market, analyst, purchases, audit, ledger, watch, bus, config, now = Date.now }) {
  const seen = new Map();
  const queues = new Map();
  const aiSpend = createSpend({ db, limits: config.limits, now });
  const forSale = new Map(); // token -> Map(serial -> price), as of the last look
  const status = { lastPollAt: null, lastError: null, eventsSeen: 0 };
  let timer = null;
  let stopping = false;

  /** Studies take minutes, so they have their own line and never hold a direct order back. */
  const queueOf = ({ account_id, spec_json }) => (JSON.parse(spec_json).mode === 'direct' ? account_id : `${account_id}/study`);

  /** Work of the same line runs one by one. Every purchase of a user goes in one, so limits are always up to date. */
  function enqueue(accountId, job) {
    const previous = queues.get(accountId) ?? Promise.resolve();
    const next = previous.then(job).catch((err) => console.error(`[engine] ${accountId}: ${err.stack ?? err}`));
    queues.set(accountId, next);
    next.then(() => queues.get(accountId) === next && queues.delete(accountId));
    return next;
  }

  const activeOrder = (id) =>
    db.get(
      `SELECT o.* FROM orders o JOIN users u USING (account_id) WHERE o.id = ? AND o.status = 'active' AND u.stopped = 0`,
      id,
    );

  function setNote(order, note) {
    if (order.status_note === note) return;
    db.run('UPDATE orders SET status_note = ? WHERE id = ?', note, order.id);
    if (note) audit.record({ accountId: order.account_id, orderId: order.id, type: 'order_waiting', data: { reason: note } });
  }

  function expireOrders() {
    for (const order of db.all(`SELECT * FROM orders WHERE status IN ('active','paused') AND expires_at <= ?`, now())) {
      db.run(`UPDATE orders SET status = 'expired' WHERE id = ?`, order.id);
      audit.record({ accountId: order.account_id, orderId: order.id, type: 'order_expired' });
    }
  }

  /** Full path of one listing for one order. Returns what happened, for the scan summary. */
  async function consider(orderId, listing) {
    const order = activeOrder(orderId);
    if (!order) return 'order_inactive';
    const spec = JSON.parse(order.spec_json);

    const quick = quickReject(spec, listing, now());
    if (quick) return quick;
    const direct = spec.mode === 'direct';
    let nft = null;
    if (direct || spec.traits.length || spec.maxRarityRank !== null) {
      nft = await market.getNft(listing.token, listing.serial);
      const mismatch = traitReject(spec, nft);
      if (mismatch) return mismatch;
    }
    const known = db.get(
      'SELECT * FROM studies WHERE order_id = ? AND token = ? AND serial = ? AND price_tb = ?',
      order.id, listing.token, listing.serial, listing.priceTinybar,
    );
    const again = known?.status === 'done' ? purchases.retryable(known.id) : null;
    if (known && known.status !== 'failed' && !again) return 'already_studied';

    const blocked = await purchases.blockedBy(order, listing.priceTinybar);
    if (blocked) {
      setNote(order, blocked);
      return blocked;
    }
    const { n, everyone } = db.get(
      `SELECT COUNT(*) everyone, SUM(account_id = ?) n FROM studies WHERE created_at > ? AND verdict IS NOT 'match'`,
      order.account_id, now() - DAY_MS,
    );
    if (!direct && !again && (n >= config.limits.studiesPerUserDay || everyone >= config.limits.studiesPerDay)) {
      setNote(order, 'study_limit');
      return 'study_limit';
    }
    setNote(order, null);
    if (again) {
      return spend(order, direct, () => {
        purchases.restart(again);
        return buy(again.id, orderId, again.study_id);
      });
    }

    // A failed study left no purchase behind, so it can be repeated.
    if (known) db.run('DELETE FROM studies WHERE id = ?', known.id);
    const study = direct ? acceptListing(order, spec, listing, nft) : await studyListing(order, spec, listing);
    if (!study) return 'study_failed';
    if (!study.decision.buy) return 'skipped';

    // The study takes a while: check again that nothing changed for the user.
    return spend(order, direct, async () => {
      const current = activeOrder(orderId);
      const blockedNow = current ? await purchases.blockedBy(current, listing.priceTinybar) : 'order_inactive';
      if (blockedNow) {
        audit.record({ accountId: order.account_id, orderId, studyId: study.id, type: 'purchase_cancelled', data: { reason: blockedNow } });
        return blockedNow;
      }
      return buy(purchases.create({ order, study }), orderId, study.id);
    });
  }

  /** A direct order is already in the line of purchases. A studied one joins it now. */
  const spend = (order, direct, job) => (direct ? job() : enqueue(order.account_id, job));

  async function buy(purchaseId, orderId, studyId) {
    const { state } = await purchases.run(purchaseId);
    // The money is back. If the NFT is still there, the next look tries again.
    if (state === 'refunded' && purchases.retryable(studyId)) db.run('UPDATE orders SET scanned = 1 WHERE id = ?', orderId);
    return state;
  }

  /** What code compared, so the person can check it. */
  const fitOf = (spec, nft) => ({
    maxPriceHbar: maxToHbar(spec.maxPriceTinybar),
    rarityRank: nft?.rarityRank ?? null,
    maxRank: spec.maxRarityRank,
    attributes: nft?.attributes ?? [],
    wantedTraits: spec.traits.map(({ type, values }) => ({
      type,
      values,
      matches: Boolean(nft) && !traitReject({ traits: [{ type, values }], maxRarityRank: null }, nft),
    })),
  });

  /** A direct order: the person already decided, so meeting every condition is enough. */
  function acceptListing(order, spec, listing, nft) {
    const record = {
      token: listing.token,
      serial: listing.serial,
      name: listing.name ?? nft?.name ?? null,
      priceHbar: tinybarToHbar(listing.priceTinybar),
      collection: spec.collection,
      direct: true,
      ...fitOf(spec, nft),
      decision: { buy: true, reason: 'meets_conditions' },
    };
    const study = {
      id: randomUUID(),
      order_id: order.id,
      account_id: order.account_id,
      token: listing.token,
      serial: listing.serial,
      price_tb: listing.priceTinybar,
      name: record.name,
      image: listing.image ?? nft?.image ?? null,
      status: 'done',
      verdict: 'match',
      result_json: JSON.stringify(record),
      created_at: now(),
    };
    db.insert('studies', study);
    audit.record({ accountId: order.account_id, orderId: order.id, studyId: study.id, type: 'match', data: record });
    return { ...study, decision: record.decision };
  }

  /** A new listing for one order. If it does not fit, the user sees which one it was and why. */
  async function considerNew(orderId, event) {
    const reason = await consider(orderId, event);
    if (!DISCARDED.includes(reason)) return;
    const order = db.get('SELECT * FROM orders WHERE id = ?', orderId);
    const spec = JSON.parse(order.spec_json);
    const priceHbar = event.priceTinybar === null ? null : tinybarToHbar(event.priceTinybar);
    const { n, repeated } = db.get(
      `SELECT COUNT(*) n, SUM(json_extract(data_json, '$.serial') = ? AND json_extract(data_json, '$.priceHbar') IS ?) repeated
       FROM events WHERE order_id = ? AND type = 'listing_discarded' AND created_at > ?`,
      event.serial, priceHbar, orderId, now() - DAY_MS,
    );
    if (repeated || n >= DISCARDED_PER_DAY) return;
    const nft = await market.getNft(event.token, event.serial).catch(() => null);
    const wrong = reason === 'traits_do_not_match' && spec.traits.find((t) => traitReject({ traits: [t], maxRarityRank: null }, nft));
    audit.record({
      accountId: order.account_id,
      orderId,
      type: 'listing_discarded',
      data: {
        token: event.token,
        serial: event.serial,
        name: event.name ?? nft?.name ?? null,
        image: nft?.image ?? null,
        priceHbar,
        reason,
        ...fitOf(spec, nft),
        ...(wrong ? { trait: { type: wrong.type, wanted: wrong.values, has: nft.attributes.find((a) => sameTrait(a.type, wrong.type))?.value ?? null } } : {}),
      },
    });
  }

  async function studyListing(order, spec, listing) {
    const study = {
      id: randomUUID(),
      order_id: order.id,
      account_id: order.account_id,
      token: listing.token,
      serial: listing.serial,
      price_tb: listing.priceTinybar,
      name: listing.name,
      image: listing.image ?? (await market.getNft(listing.token, listing.serial).catch(() => null))?.image ?? null,
      status: 'running',
      created_at: now(),
    };
    db.insert('studies', study);
    const base = {
      token: study.token,
      serial: study.serial,
      name: study.name,
      priceHbar: tinybarToHbar(study.price_tb),
      collection: spec.collection,
    };
    const notify = (type, data) => bus.emit('live', { accountId: order.account_id, orderId: order.id, studyId: study.id, type, data });
    notify('study_started', base);

    const steps = [];
    try {
      const result = await analyst.study({
        spec,
        ruleText: order.rule_text,
        listing,
        onStep: ({ tool, why, input, result: found, error }) => {
          const saw = error ? [] : explainLookup(tool, found);
          const step = { tool, why, at: now(), ...(saw.length ? { saw } : {}), ...(Object.keys(input).length ? { input } : {}), ...(error ? { error } : {}) };
          steps.push(step);
          db.run('UPDATE studies SET result_json = ? WHERE id = ?', JSON.stringify({ steps }), study.id);
          notify('study_step', step);
        },
      });
      const { usage, ...conclusion } = result;
      aiSpend.add(order.account_id, usage);
      const decision = decide({ study: result, spec, listing });
      const record = { ...base, steps, ...conclusion, decision, finishedAt: now() };
      db.run(
        `UPDATE studies SET status = 'done', verdict = ?, result_json = ? WHERE id = ?`,
        decision.buy ? 'buy' : 'skip',
        JSON.stringify(record),
        study.id,
      );
      audit.record({ accountId: order.account_id, orderId: order.id, studyId: study.id, type: 'study', data: record });
      return { ...study, decision };
    } catch (err) {
      console.error(`[engine] study ${study.id} failed: ${err.message}`);
      db.run(`UPDATE studies SET status = 'failed', result_json = ? WHERE id = ?`, JSON.stringify({ steps, error: 'study_failed', finishedAt: now() }), study.id);
      notify('study_failed', base);
      return null;
    }
  }

  /** Looks at what is already listed for an order, cheapest first. */
  async function scan(orderId) {
    const order = activeOrder(orderId);
    if (!order) return;
    const spec = JSON.parse(order.spec_json);
    // An order with a start time waits; the first look happens once it is due.
    if (spec.startsAt && now() < spec.startsAt) return;
    const firstTime = !order.scanned;
    db.run('UPDATE orders SET scanned = ? WHERE id = ?', now(), orderId);

    const [trait] = spec.traits;
    const lists = spec.serials?.length
      ? [(await Promise.all(spec.serials.map((serial) => market.getListingOf(spec.token, serial)))).filter(Boolean)]
      : trait
        ? await Promise.all((trait.exact ?? trait.values.map((value) => ({ type: trait.type, value }))).map((t) => market.getListings(spec.token, { trait: t })))
        : [await market.getListings(spec.token)];
    const listings = lists.flat().sort((a, b) => a.priceTinybar - b.priceTinybar);

    db.run('UPDATE orders SET market_json = ? WHERE id = ?', JSON.stringify({ forSale: listings.length, cheapestHbar: listings.length ? tinybarToHbar(listings[0].priceTinybar) : null }), orderId);

    const results = {};
    const outcomes = new Map();
    let studied = 0;
    let failed = 0;
    for (const listing of listings) {
      const result = await consider(orderId, listing);
      outcomes.set(listing, result);
      results[result] = (results[result] ?? 0) + 1;
      if (['skipped', 'study_failed', 'delivered', 'refunded', 'failed'].includes(result)) studied++;
      if (['refunded', 'failed'].includes(result)) failed++;
      // The list goes from cheap to expensive, and limits affect all that follows.
      const done = ['too_expensive', 'order_inactive', 'order_filled', 'daily_limit', 'allowance_too_low', 'agent_needs_hbar', 'study_limit'];
      if ((spec.mode === 'direct' ? failed : studied) >= SCAN_CANDIDATES || done.includes(result)) break;
    }
    if (firstTime) {
      audit.record({
        accountId: order.account_id,
        orderId,
        type: 'scan',
        data: {
          listings: listings.length,
          cheapestHbar: listings.length ? tinybarToHbar(listings[0].priceTinybar) : null,
          withinPrice: listings.filter((l) => !overMax(l.priceTinybar, spec.maxPriceTinybar)).length,
          studied,
          direct: spec.mode === 'direct',
          results,
          maxPriceHbar: maxToHbar(spec.maxPriceTinybar),
          cheapest: listings.slice(0, SCAN_SHOWN).map((l) => ({
            serial: l.serial,
            name: l.name,
            image: l.image ?? null,
            priceHbar: tinybarToHbar(l.priceTinybar),
            result: overMax(l.priceTinybar, spec.maxPriceTinybar) ? 'too_expensive' : (outcomes.get(l) ?? 'not_reached'),
          })),
        },
      });
    }
  }

  async function pollEvents() {
    const nowS = Math.floor(now() / 1000);
    const cursor = Math.max(Number(db.getKv(CURSOR) ?? nowS), nowS - MAX_CATCH_UP_S);
    watch.checking();
    if (watch.isEmpty()) {
      const earlier = await market.getEventsSince(nowS - SEED_S, { maxPages: 1 });
      await watch.seed(earlier.events.filter((e) => e.at <= cursor));
    }
    const { events, complete } = await market.getEventsSince(cursor - OVERLAP_S);
    const restarted = !seen.size;
    const fresh = [];
    for (const event of events) {
      const key = `${event.type}/${event.token}/${event.serial}/${event.at}/${event.priceTinybar}`;
      if (seen.has(key)) continue;
      seen.set(key, event.at);
      status.eventsSeen++;
      // After a restart the last seconds are read twice, and they count once.
      if (!restarted || event.at > cursor) fresh.push(event);
      if (event.type !== 'listed' && event.type !== 'price_changed') continue;
      for (const order of db.all(
        `SELECT o.id, o.account_id, o.spec_json FROM orders o JOIN users u USING (account_id)
         WHERE o.status = 'active' AND o.token = ? AND u.stopped = 0 ORDER BY o.confirmed_at`,
        event.token,
      )) {
        enqueue(queueOf(order), () => considerNew(order.id, event));
      }
    }
    // Too many events to read at once: the scan of current listings covers the gap.
    if (!complete) db.run(`UPDATE orders SET scanned = 1 WHERE status = 'active' AND scanned > 1`);
    const latest = events.reduce((max, e) => Math.max(max, e.at), cursor);
    db.setKv(CURSOR, latest);
    for (const [key, at] of seen) if (at < latest - 2 * OVERLAP_S) seen.delete(key);
    await watch.checked(fresh);
  }

  /**
   * The list of what is for sale, for the collections somebody is hunting. SentX publishes
   * its events a minute or two late, and here a new listing shows up at once.
   */
  async function pollListings() {
    const orders = db.all(`SELECT o.id, o.account_id, o.token, o.spec_json FROM orders o JOIN users u USING (account_id) WHERE o.status = 'active' AND u.stopped = 0 ORDER BY o.confirmed_at`);
    const tokens = new Set(orders.map((o) => o.token));
    for (const token of forSale.keys()) if (!tokens.has(token)) forSale.delete(token);
    await Promise.all([...tokens].map(async (token) => {
      const listings = await market.getListings(token);
      const before = forSale.get(token);
      forSale.set(token, new Map(listings.map((l) => [l.serial, l.priceTinybar])));
      // The first time there is nothing to compare with, and the scan looks at all of them.
      if (!before) return db.run(`UPDATE orders SET scanned = 1 WHERE status = 'active' AND token = ? AND scanned > 1`, token);
      const fresh = listings.filter((l) => before.get(l.serial) !== l.priceTinybar);
      for (const order of orders.filter((o) => o.token === token)) {
        const { maxPriceTinybar } = JSON.parse(order.spec_json);
        for (const listing of fresh.filter((l) => !overMax(l.priceTinybar, maxPriceTinybar))) enqueue(queueOf(order), () => considerNew(order.id, listing));
      }
    }));
  }

  async function tick() {
    const listings = pollListings().catch((err) => console.error(`[engine] listings: ${err.message}`));
    try {
      expireOrders();
      // Pending purchases first: they may hold somebody's money or NFT.
      for (const p of purchases.openPurchases()) {
        if (!queues.has(p.account_id)) enqueue(p.account_id, () => purchases.run(p.id));
      }
      await pollEvents();
      await listings;
      for (const order of db.all(
        `SELECT o.id, o.account_id, o.spec_json FROM orders o JOIN users u USING (account_id) WHERE o.status = 'active' AND u.stopped = 0 AND o.scanned < ?`,
        now() - RESCAN_MS,
      )) {
        if (!queues.has(queueOf(order))) enqueue(queueOf(order), () => scan(order.id));
      }
      status.lastPollAt = now();
      status.lastError = null;
    } catch (err) {
      status.lastError = err.message;
      console.error(`[engine] ${err.message}`);
    }
    await listings;
    await audit.publishPending().catch((err) => console.error(`[audit] ${err.message}`));
    await ledger?.publishPending().catch((err) => console.error(`[public record] ${err.message}`));
  }

  return {
    status,
    tick,
    /** Resolves when nothing is queued. */
    async idle() {
      while (queues.size) await Promise.all(queues.values());
    },
    /** Looks at an order right away: when it is confirmed, resumed, or the allowance grows. */
    scanNow: ({ id }) => enqueue(queueOf(db.get('SELECT * FROM orders WHERE id = ?', id)), () => scan(id)),
    start() {
      // A study cannot survive a restart; it will be repeated if the NFT is still there.
      db.run(`UPDATE studies SET status = 'failed' WHERE status = 'running'`);
      const loop = async () => {
        await tick();
        if (!stopping) timer = setTimeout(loop, config.pollMs);
      };
      loop();
    },
    async stop() {
      stopping = true;
      clearTimeout(timer);
      await this.idle();
    },
  };
}
