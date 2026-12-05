// The purchase, as a state machine that survives a crash at any point.
//
//   created → pulling → funded → buying → bought → delivering → delivered
//                │         └────────┴─→ refund_due → refunding → refunded
//                └─→ failed
//
// The id of every transaction is saved before sending it. If its outcome is
// unknown, the purchase waits in "-ing" until the mirror node can tell.

import { randomUUID } from 'node:crypto';
import { hbarToTinybar, tinybarToHbar } from './hbar.js';

const WAITING = ['pulling', 'buying', 'delivering', 'refunding'];
const OPEN = ['created', 'funded', 'bought', 'refund_due', ...WAITING];
/** HBAR the agent keeps for network fees. Below this it does not start purchases. */
const FEE_FLOAT_TINYBAR = hbarToTinybar(10);
const MAX_RETRY_MS = 3_600_000;
/** SentX takes a while to notice the HBAR that has just reached the agent. */
const BALANCE_WAIT_MS = 5_000;
const BALANCE_TRIES = 24;
/** Times the same NFT is tried, when the money came back and it is still for sale. */
const MAX_TRIES = 3;
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

const marks = (list) => list.map(() => '?').join(',');

/** Network errors before any money moves are tried again this many times. */
const CREATED_TRIES = 3;

export function createPurchases({ db, chain, mirror, market, audit, config, now = Date.now, wait = sleep }) {
  const get = (id) => db.get('SELECT * FROM purchases WHERE id = ?', id);
  const memo = (p) => `Sharkly ${p.id.slice(0, 8)}`;

  function log(p, type, data = {}) {
    audit.record({
      accountId: p.account_id,
      orderId: p.order_id,
      studyId: p.study_id,
      type,
      data: { purchase: p.id, token: p.token, serial: p.serial, priceHbar: tinybarToHbar(p.price_tb), ...data },
    });
  }

  function move(p, state, fields = {}) {
    const row = { ...fields, state, updated_at: now() };
    const cols = Object.keys(row);
    db.run(`UPDATE purchases SET ${cols.map((c) => `${c} = ?`).join(', ')} WHERE id = ?`, ...cols.map((c) => row[c] ?? null), p.id);
  }

  /** Saves the transaction id, sends it, and settles the state if the outcome is known. */
  async function send(p, state, column, prepare) {
    const { txId, submit, saleCode } = await prepare();
    move(p, state, { [column]: txId, ...(saleCode ? { sale_code: saleCode } : {}) });
    await settle(get(p.id), await submit());
  }

  const txOf = { pulling: 'pull_tx', buying: 'buy_tx', delivering: 'deliver_tx', refunding: 'refund_tx' };

  async function settle(p, outcome) {
    if (outcome === null) return;
    const ok = outcome === 'SUCCESS';
    const tx = p[txOf[p.state]];
    switch (p.state) {
      case 'pulling':
        if (!ok) {
          move(p, 'failed', { error: outcome });
          return log(p, 'purchase_failed', { reason: outcome, tx, moneyMoved: false });
        }
        move(p, 'funded');
        return log(p, 'funds_received', { tx });
      case 'buying':
        if (!ok) {
          move(p, 'refund_due', { error: outcome });
          return log(p, 'sale_failed', { reason: outcome, tx });
        }
        move(p, 'bought', { attempts: 0 });
        return log(p, 'nft_bought', { tx });
      case 'delivering': {
        if (!ok) {
          move(p, 'bought', { error: outcome, attempts: p.attempts + 1 });
          return log(p, 'delivery_failed', { reason: outcome, tx, attempt: p.attempts + 1 });
        }
        move(p, 'delivered', { error: null });
        log(p, 'nft_delivered', { tx });
        return completeOrder(p.order_id);
      }
      case 'refunding':
        if (!ok) return move(p, 'refund_due', { error: outcome, attempts: p.attempts + 1 });
        move(p, 'refunded');
        return log(p, 'refunded', { tx, reason: p.error });
    }
  }

  function completeOrder(orderId) {
    const order = db.get('SELECT * FROM orders WHERE id = ?', orderId);
    const { n } = db.get(`SELECT COUNT(*) n FROM purchases WHERE order_id = ? AND state = 'delivered'`, orderId);
    const spec = JSON.parse(order.spec_json);
    if (order.status === 'completed' || n + (spec.alreadyBought ?? 0) < spec.quantity) return;
    db.run(`UPDATE orders SET status = 'completed' WHERE id = ?`, orderId);
    audit.record({ accountId: order.account_id, orderId, type: 'order_completed', data: { bought: n } });
  }

  const stopped = (p) => Boolean(db.get('SELECT stopped FROM users WHERE account_id = ?', p.account_id).stopped);

  /** Asks SentX for the sale until it sees the balance, or gives up. Nothing has been sent yet. */
  async function prepareSale(p, args) {
    for (let attempt = 1; ; attempt++) {
      try {
        return await chain.prepareSale(args);
      } catch (err) {
        if (!/not enough balance/i.test(err.message) || attempt >= BALANCE_TRIES) throw err;
        await wait(BALANCE_WAIT_MS);
        if (stopped(p)) throw new Error('STOPPED_BY_USER');
      }
    }
  }

  /** One step forward. Returns false when there is nothing to do right now. */
  async function step(p) {
    const common = { user: p.account_id, token: p.token, serial: p.serial, priceTinybar: p.price_tb, memo: memo(p) };
    switch (p.state) {
      case 'created': {
        // Stop, pause or cancel before the money moves: nothing to pull back, no fees.
        const order = db.get('SELECT status FROM orders WHERE id = ?', p.order_id);
        if (stopped(p) || ['paused', 'cancelled'].includes(order?.status)) {
          move(p, 'failed', { error: 'STOPPED_BEFORE_PAYING' });
          log(p, 'purchase_failed', { reason: 'stopped', moneyMoved: false });
          return true;
        }
        if (!retryDue(p)) return false;
        // Associating costs a little; doing it before touching the user's money
        // means a failure here costs them nothing.
        try {
          await chain.ensureAssociated(p.token);
          const listing = await market.getListingOf(p.token, p.serial);
          const seller = JSON.parse(db.get('SELECT spec_json FROM orders WHERE id = ?', p.order_id)?.spec_json ?? '{}').seller;
          if (listing?.priceTinybar !== p.price_tb || (seller && listing.seller !== seller)) {
            move(p, 'failed', { error: 'LISTING_CHANGED' });
            log(p, 'purchase_failed', { reason: listing ? 'price_changed' : 'no_longer_listed', moneyMoved: false });
            return true;
          }
        } catch (err) {
          // A network hiccup is tried again a few times before the NFT is given up.
          if (p.attempts < CREATED_TRIES) {
            move(p, 'created', { error: err.message, attempts: p.attempts + 1 });
            return false;
          }
          move(p, 'failed', { error: err.message });
          log(p, 'purchase_failed', { reason: err.message, moneyMoved: false });
          return true;
        }
        await send(p, 'pulling', 'pull_tx', () => chain.preparePull(common));
        return true;
      }

      case 'funded':
        if (stopped(p)) {
          move(p, 'refund_due', { error: 'STOPPED_BY_USER' });
          return true;
        }
        try {
          await send(p, 'buying', 'buy_tx', () => prepareSale(p, common));
        } catch (err) {
          // Only a failure before sending gets here with the state unchanged.
          if (get(p.id).state !== 'funded') throw err;
          move(p, 'refund_due', { error: err.message });
          log(p, 'sale_failed', { reason: err.message });
        }
        return true;

      case 'bought':
        if (!retryDue(p)) return false;
        if (!p.attempts) await confirmWithSentx(p);
        await send(p, 'delivering', 'deliver_tx', () => chain.prepareDelivery(common));
        return true;

      case 'refund_due':
        if (!retryDue(p)) return false;
        await send(p, 'refunding', 'refund_tx', () => chain.prepareRefund(common));
        return true;

      default: {
        if (!WAITING.includes(p.state)) return false;
        const outcome = await chain.outcome(p[txOf[p.state]]);
        if (outcome === null) return false;
        await settle(p, outcome);
        return true;
      }
    }
  }

  const retryDue = (p) =>
    !p.attempts || now() - p.updated_at >= Math.min(30_000 * 2 ** p.attempts, MAX_RETRY_MS);

  /** SentX also sees the sale on chain, so failing here never blocks the delivery. */
  async function confirmWithSentx(p) {
    for (let attempt = 1; attempt <= 3; attempt++) {
      try {
        const res = await chain.confirmSale({ saleCode: p.sale_code, txId: p.buy_tx });
        if (res.success) return;
      } catch (err) {
        console.error(`[purchase ${p.id}] SentX confirmation ${attempt}/3: ${err.message}`);
      }
    }
    log(p, 'sale_not_confirmed_by_sentx', { tx: p.buy_tx });
  }

  return {
    /**
     * Why a purchase of this price cannot start now, or null. Checked before the
     * AI study, to not waste it, and again right before buying.
     */
    async blockedBy(order, priceTinybar) {
      const spec = JSON.parse(order.spec_json);
      const { perPurchaseTinybar, perDayTinybar } = config.limits;
      if (perPurchaseTinybar !== null && priceTinybar > perPurchaseTinybar) return 'purchase_limit';
      const { taken } = db.get(
        `SELECT COUNT(*) taken FROM purchases WHERE order_id = ? AND state NOT IN ('failed','refunded','refund_due','refunding')`,
        order.id,
      );
      if (taken + (spec.alreadyBought ?? 0) >= spec.quantity) return 'order_filled';
      const { spent } = db.get(
        `SELECT COALESCE(SUM(price_tb), 0) spent FROM purchases WHERE account_id = ? AND created_at > ? AND state NOT IN ('failed','refunded')`,
        order.account_id,
        now() - 86_400_000,
      );
      if (perDayTinybar !== null && spent + priceTinybar > perDayTinybar) return 'daily_limit';
      if (chain.simulated) return null;

      const { usable } = await mirror.getAllowance(order.account_id, config.agentAccountId);
      if (usable < priceTinybar) return 'allowance_too_low';
      const { owed } = db.get(
        `SELECT COALESCE(SUM(price_tb), 0) owed FROM purchases WHERE state IN ('funded','buying','refund_due','refunding')`,
      );
      if ((await mirror.getBalanceTinybar(config.agentAccountId)) < owed + FEE_FLOAT_TINYBAR) return 'agent_needs_hbar';
      return null;
    },

    create({ order, study }) {
      const id = randomUUID();
      const t = now();
      db.insert('purchases', {
        id,
        study_id: study.id,
        order_id: order.id,
        account_id: order.account_id,
        token: study.token,
        serial: study.serial,
        price_tb: study.price_tb,
        state: 'created',
        created_at: t,
        updated_at: t,
      });
      return id;
    },

    /** The purchase of a study, when its money came back and it is worth another try. */
    retryable(studyId) {
      return db.get(`SELECT * FROM purchases WHERE study_id = ? AND state = 'refunded' AND tries < ?`, studyId, MAX_TRIES) ?? null;
    },

    /** Starts a refunded purchase again. Its earlier transactions stay in the history. */
    restart(p) {
      move(p, 'created', { error: null, attempts: 0, tries: p.tries + 1, pull_tx: null, buy_tx: null, sale_code: null, deliver_tx: null, refund_tx: null });
      log(p, 'purchase_retried');
    },

    /** Advances one purchase as far as it can go now. */
    async run(id) {
      for (let i = 0; i < 12; i++) {
        if (!(await step(get(id)))) break;
      }
      return get(id);
    },

    openPurchases: () => db.all(`SELECT * FROM purchases WHERE state IN (${marks(OPEN)}) ORDER BY created_at`, ...OPEN),
  };
}
