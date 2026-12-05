// HTTP API and static files. Everything under /api except login and public
// settings needs a wallet session, and only ever touches that wallet's data.

import { randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import express from 'express';
import { AuthError } from './auth.js';
import { readEnvelopes } from './audit.js';
import { maxToHbar, overMax, tinybarToHbar } from './hbar.js';
import { PICTURE_WIDTHS } from '../web/src/image-url.js';
import { canBuyDirectly, RuleError } from './rules.js';
import { quickReject } from './filter.js';
import { createSpend } from './spend.js';

/** With no maximum, the order pays up to today's price plus this margin. */
const ANY_PRICE_MARGIN = 1.25;

const COOKIE = 'sharkly_session';
const WEB_DIST = fileURLToPath(new URL('../web/dist', import.meta.url));
const LIVE_STATES = `('active','paused')`;

const MAX_TURNS = 41;
const MAX_PHOTOS = 4;
const MAX_PHOTO_CHARS = 1_400_000;

const validPhotos = ({ role, images }) =>
  images === undefined ||
  (role === 'user' &&
    Array.isArray(images) &&
    images.every(
      (p) =>
        ['image/jpeg', 'image/png', 'image/webp'].includes(p?.type) &&
        typeof p.data === 'string' &&
        p.data.length <= MAX_PHOTO_CHARS &&
        /^[A-Za-z0-9+/]+={0,2}$/.test(p.data),
    ));

class HttpError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

/** Fixed window counter. Enough for one process. */
function limiter(max, windowMs) {
  const hits = new Map();
  return (key) => {
    const t = Date.now();
    if (hits.size > 10_000) hits.clear();
    const hit = hits.get(key);
    if (!hit || t > hit.until) hits.set(key, { n: 1, until: t + windowMs });
    else if (++hit.n > max) throw new HttpError(429, 'Too many requests. Try again later.');
  };
}

export function createApp({ showcase, db, auth, rules, engine, watch, audit, ledger, listings, sends, chats, fees, market, mirror, chain, config, bus, pictures, traitShapes, now = Date.now }) {
  const app = express();
  app.disable('x-powered-by');
  app.set('trust proxy', 'loopback');
  app.use((req, res, next) => {
    res.set({
      'Content-Security-Policy': [
        "default-src 'self'",
        "img-src 'self' data: https:",
        "style-src 'self' 'unsafe-inline'",
        "font-src 'self' data: https://fonts.gstatic.com",
        "connect-src 'self' https://*.walletconnect.com https://*.walletconnect.org wss://*.walletconnect.com wss://*.walletconnect.org https://*.reown.com",
        "frame-src https://verify.walletconnect.com https://verify.walletconnect.org",
        "frame-ancestors 'none'",
        "base-uri 'none'",
        "object-src 'none'",
      ].join('; '),
      'X-Content-Type-Options': 'nosniff',
      'Referrer-Policy': 'same-origin',
      ...(config.publicUrl.startsWith('https') ? { 'Strict-Transport-Security': 'max-age=31536000' } : {}),
    });
    next();
  });

  const api = express.Router();
  const smallJson = express.json({ limit: '64kb' });
  // Photos make this one bigger, so it is only read after checking the session.
  api.use((req, res, next) => (req.path === '/orders/interpret' || (req.method === 'PUT' && req.path.startsWith('/chats/')) ? next() : smallJson(req, res, next)));
  api.use((req, res, next) => {
    res.set('Cache-Control', 'no-store');
    // Besides SameSite cookies: a page from another origin cannot send these.
    if (req.method !== 'GET' && req.get('origin') && req.get('origin') !== config.publicUrl) {
      throw new HttpError(403, 'Wrong origin.');
    }
    next();
  });

  const spend = createSpend({ db, limits: config.limits, now });
  const limitLogin = limiter(20, 60_000);
  const limitRules = limiter(80, 86_400_000);
  const limitRulesTotal = limiter(400, 86_400_000);
  const limitVerify = limiter(10, 60_000);
  const limitPictures = limiter(600, 60_000);
  const limitShapes = limiter(40, 60_000);
  // SentX allows about one request a second per key, so no account may take it all.
  const limitMarket = limiter(30, 60_000);

  const readCookie = (req) =>
    req.headers.cookie?.split(';').map((c) => c.trim().split('=')).find(([name]) => name === COOKIE)?.[1];
  const cookieOptions = { httpOnly: true, sameSite: 'strict', secure: config.publicUrl.startsWith('https'), path: '/' };

  const session = (req, res, next) => {
    req.accountId = auth.authenticate(readCookie(req));
    if (!req.accountId) throw new HttpError(401, 'Connect your wallet.');
    next();
  };
  const getUser = (accountId) => db.get('SELECT * FROM users WHERE account_id = ?', accountId);
  const ownOrder = (req) => {
    const order = db.get('SELECT * FROM orders WHERE id = ? AND account_id = ?', req.params.id, req.accountId);
    if (!order) throw new HttpError(404, 'Order not found.');
    return order;
  };
  const record = (order, type, data) => audit.record({ accountId: order.account_id, orderId: order.id, type, data });

  // ── Shapes sent to the browser ─────────────────────────────────

  const viewOrder = (o) => {
    const stats = db.get(
      `SELECT (SELECT COUNT(*) FROM studies WHERE order_id = ?1 AND status = 'done' AND verdict != 'match') studied,
              (SELECT COUNT(*) FROM purchases WHERE order_id = ?1 AND state = 'delivered') bought,
              (SELECT COALESCE(SUM(price_tb), 0) FROM purchases WHERE order_id = ?1 AND state = 'delivered') spent`,
      o.id,
    );
    const { maxPriceTinybar, ...spec } = JSON.parse(o.spec_json);
    return {
      id: o.id,
      status: o.status,
      waitingFor: o.status === 'active' ? o.status_note : null,
      rule: o.rule_text,
      spec: { ...spec, maxPriceHbar: maxToHbar(maxPriceTinybar) },
      canBuyDirectly: canBuyDirectly(spec),
      chatId: o.chat_id ?? null,
      createdAt: o.created_at,
      confirmedAt: o.confirmed_at,
      market: o.market_json ? JSON.parse(o.market_json) : null,
      scannedAt: o.scanned > 1 ? o.scanned : null,
      movements: o.confirmed_at ? watch.eventsIn(o.token, o.confirmed_at) : 0,
      studied: stats.studied,
      bought: stats.bought,
      spentHbar: tinybarToHbar(stats.spent),
    };
  };
  const viewStudy = (s) => ({
    id: s.id,
    orderId: s.order_id,
    token: s.token,
    serial: s.serial,
    name: s.name,
    image: s.image,
    priceHbar: tinybarToHbar(s.price_tb),
    status: s.status,
    verdict: s.verdict,
    result: s.result_json ? JSON.parse(s.result_json) : null,
    createdAt: s.created_at,
    purchase: viewPurchase(db.get('SELECT * FROM purchases WHERE study_id = ?', s.id)),
  });
  const viewPurchase = (p) =>
    p && {
      id: p.id,
      state: p.state,
      error: p.error,
      transactions: { pull: p.pull_tx, buy: p.buy_tx, deliver: p.deliver_tx, refund: p.refund_tx },
      updatedAt: p.updated_at,
    };
  const viewEvent = (e) => ({
    id: e.id,
    orderId: e.order_id,
    studyId: e.study_id,
    type: e.type,
    data: JSON.parse(e.data_json),
    at: e.created_at,
    hcs: e.hcs_seq ? { sequence: e.hcs_seq, txId: e.hcs_tx } : null,
  });

  // ── Public ─────────────────────────────────────────────────────

  api.get('/config', (req, res) => {
    res.json({
      network: config.network,
      agentAccountId: config.agentAccountId,
      sentxMarketAccount: config.sentxMarketAccount,
      walletConnectProjectId: config.walletConnectProjectId,
      dryRun: config.dryRun,
      chatFeeHbar: fees?.feeHbar ?? 0,
      signInOpen: config.signInOpen !== false,
      model: config.model,
      // The open topic where the agent writes every purchase it finished.
      publicRecord: ledger?.topicId() ?? null,
      limits: {
        perPurchaseHbar: maxToHbar(config.limits.perPurchaseTinybar),
        perDayHbar: maxToHbar(config.limits.perDayTinybar),
        activeOrders: config.limits.activeOrdersPerUser,
      },
    });
  });

  api.get('/health', (req, res) => {
    const { lastPollAt, lastError } = engine.status;
    const healthy = lastPollAt !== null && now() - lastPollAt < Math.max(120_000, config.pollMs * 4);
    res.status(healthy ? 200 : 503).json({ healthy, lastPollAt, lastError: lastError ? 'see server log' : null });
  });

  /** Collections to look at, for the cover page and the first order. */
  api.get('/showcase', async (req, res) => {
    res.set('Cache-Control', 'public, max-age=300').json({ collections: await showcase() });
  });

  // Everything Sharkly has done for everyone, counted from its own database, read at most every 30 s.
  let totalsCache = { at: 0, value: null };
  api.get('/totals', (req, res) => {
    if (now() - totalsCache.at > 30_000) {
      const t = db.get(`SELECT
        (SELECT COUNT(*) FROM users) people,
        (SELECT COUNT(*) FROM (SELECT id FROM chats UNION SELECT chat_id FROM chat_fees)) chats,
        (SELECT COUNT(*) FROM orders WHERE status != 'draft') orders,
        (SELECT COUNT(*) FROM studies WHERE status = 'done') studied,
        (SELECT COUNT(*) FROM purchases WHERE state = 'delivered') bought,
        (SELECT COALESCE(SUM(price_tb), 0) FROM purchases WHERE state = 'delivered') spent,
        (SELECT COUNT(*) FROM listings WHERE state = 'done') listed,
        (SELECT COUNT(*) FROM events WHERE type IN ('nft_sent', 'nft_airdropped', 'nft_send_scheduled')) sent`);
      totalsCache = { at: now(), value: { ...t, spentHbar: tinybarToHbar(t.spent), spent: undefined, actions: t.bought + t.listed + t.sent, simulated: config.dryRun } };
    }
    res.set('Cache-Control', 'public, max-age=30').json(totalsCache.value);
  });

  api.use((req, res, next) => {
    if (config.signInOpen === false) throw new HttpError(403, 'Sharkly is not open yet.');
    next();
  });

  api.post('/auth/challenge', (req, res) => {
    limitLogin(req.ip);
    res.json(auth.createChallenge(req.body?.accountId));
  });
  api.post('/auth/login', async (req, res) => {
    limitLogin(req.ip);
    const { token, accountId, maxAgeMs } = await auth.login(req.body ?? {});
    res.cookie(COOKIE, token, { ...cookieOptions, maxAge: maxAgeMs }).json({ accountId });
  });
  api.post('/auth/logout', (req, res) => {
    auth.logout(readCookie(req));
    res.clearCookie(COOKIE, cookieOptions).json({ ok: true });
  });

  // ── With a wallet session ──────────────────────────────────────

  api.use(session);

  // The agent's own HBAR, which pays every purchase before the allowance pays it back.
  // Read at most every 15 seconds, however many people have the page open.
  let agentHbar = { at: 0, value: null };
  async function agentBalance() {
    if (now() - agentHbar.at < 15_000) return agentHbar.value;
    const tinybar = await Promise.resolve().then(() => mirror.getBalanceTinybar(config.agentAccountId)).catch(() => null);
    agentHbar = { at: now(), value: tinybar === null ? agentHbar.value : tinybarToHbar(tinybar) };
    return agentHbar.value;
  }

  api.get('/me', async (req, res) => {
    const user = getUser(req.accountId);
    let allowance = null;
    try {
      const a = await mirror.getAllowance(user.account_id, config.agentAccountId);
      allowance = {
        remainingHbar: tinybarToHbar(a.remaining),
        balanceHbar: tinybarToHbar(a.balance),
        usableHbar: tinybarToHbar(a.usable),
        endsAt: null,
        endSchedule: null,
      };
      // Only a real limit can end. Not knowing the date never hides the limit.
      if (a.remaining > 0 && !config.dryRun) {
        const end = await mirror.getAllowanceEnd?.(user.account_id, config.agentAccountId).catch(() => null);
        if (end) Object.assign(allowance, { endsAt: end.at, endSchedule: end.scheduleId });
      }
    } catch (err) {
      console.error(`[api] allowance of ${user.account_id}: ${err.message}`);
    }
    const since = user.prev_seen_at;
    const count = (sql) => db.get(sql, user.account_id, since).n;
    res.json({
      accountId: user.account_id,
      stopped: Boolean(user.stopped),
      topicId: user.topic_id,
      allowance,
      aiShare: spend.share(req.accountId),
      agentHbar: await agentBalance(),
      lastVisit: {
        at: since,
        studied: count(`SELECT COUNT(*) n FROM studies WHERE account_id = ? AND created_at > ? AND status = 'done' AND verdict != 'match'`),
        bought: count(`SELECT COUNT(*) n FROM purchases WHERE account_id = ? AND updated_at > ? AND state = 'delivered'`),
        refunded: count(`SELECT COUNT(*) n FROM purchases WHERE account_id = ? AND updated_at > ? AND state = 'refunded'`),
      },
    });
  });

  /** What the agent has been looking at, now and while nobody was. */
  api.get('/watch', (req, res) => res.json(watch.view({ since: getUser(req.accountId).prev_seen_at })));

  /** What the chat can tell a person about their own orders. */
  async function activityOf(accountId) {
    const user = getUser(accountId);
    const { recent, ...looking } = watch.view({ since: now() - 86_400_000 });
    const orders = db.all(`SELECT * FROM orders WHERE account_id = ? AND status != 'draft' AND hidden = 0 ORDER BY created_at DESC LIMIT 10`, accountId);
    const allowance = await mirror.getAllowance(accountId, config.agentAccountId).catch(() => null);
    return {
      watching: { stoppedByUser: Boolean(user.stopped), secondsSinceLastLook: looking.lastAt && Math.round((now() - looking.lastAt) / 1000), lastHours: looking.hours.filter((h) => h.checks).slice(-6) },
      simulation: config.dryRun,
      leftToSpendHbar: allowance && tinybarToHbar(allowance.usable),
      orders: orders.map(viewOrder).map(({ spec, ...o }) => ({
        rule: o.rule, status: o.status, waitingFor: o.waitingFor, collection: spec.collection, token: spec.token, mode: spec.mode, maxPriceHbar: spec.maxPriceHbar,
        quantity: spec.quantity, bought: o.bought + (spec.alreadyBought ?? 0), studied: o.studied, movementsInCollection: o.movements,
      })),
      latest: db
        .all(`SELECT * FROM events WHERE account_id = ? AND type IN ('study', 'match', 'listing_discarded', 'nft_delivered', 'refunded') ORDER BY id DESC LIMIT 12`, accountId)
        .map(viewEvent)
        .map(({ type, at, data: d }) => ({
          type, at: new Date(at).toISOString(), serial: d.serial, name: d.name, priceHbar: d.priceHbar, reason: d.reason ?? d.decision?.reason, headline: d.headline,
          valueLowHbar: d.valueLowHbar, valueHighHbar: d.valueHighHbar, confidencePercent: d.confidencePercent,
        })),
    };
  }

  api.get('/orders', (req, res) => {
    const orders = db.all(`SELECT * FROM orders WHERE account_id = ? AND status != 'draft' AND hidden = 0 ORDER BY created_at DESC LIMIT 100`, req.accountId);
    res.json({ orders: orders.map(viewOrder) });
  });

  /** Reads a rule, or the answer to a question about it. "ready" saves a draft. */
  api.post('/orders/interpret', express.json({ limit: '6mb' }), async (req, res) => {
    const { conversation } = req.body ?? {};
    const valid =
      Array.isArray(conversation) &&
      conversation.length % 2 === 1 &&
      conversation.length <= MAX_TURNS &&
      conversation.every(
        (m, i) => m?.role === (i % 2 ? 'assistant' : 'user') && typeof m.text === 'string' && m.text.length <= (i % 2 ? 8000 : 1000) && validPhotos(m) && (m.text.trim() || m.images?.length),
      ) &&
      conversation.flatMap((m) => m.images ?? []).length <= MAX_PHOTOS;
    if (conversation?.length > MAX_TURNS) throw new HttpError(400, 'This conversation is too long. Start a new one.');
    if (!valid) throw new HttpError(400, `Write your message, in up to 1,000 characters and ${MAX_PHOTOS} photos.`);
    limitRules(req.accountId);
    limitRulesTotal('all');
    spend.check(req.accountId);
    const charged = fees ? await fees.charge(req.accountId, req.body.chatId) : 0;

    const result = await rules.interpret(conversation, {
      onStep: (step) => bus.emit('reading', { accountId: req.accountId, ...step }),
      onUsage: (usage) => spend.add(req.accountId, usage),
      activity: () => activityOf(req.accountId),
      wallet: listings && (() => listings.mine(req.accountId)),
      accountId: req.accountId,
      timeZone: req.body.timeZone,
    });
    // Finding the shape of a trait takes a while, so it starts before the page asks for it.
    for (const p of result.photos ?? []) if (p.trait) traitShapes.get(p.trait).catch(() => {});
    const aiShare = spend.share(req.accountId);
    if (result.status !== 'ready') return res.json({ ...result, aiShare, charged });
    const id = randomUUID();
    db.run(`DELETE FROM orders WHERE account_id = ? AND status = 'draft'`, req.accountId);
    db.insert('orders', {
      id,
      account_id: req.accountId,
      status: 'draft',
      // After a talk about other things, the order in one sentence is clearer than every message.
      rule_text: (conversation.length > 1 && result.rule) || conversation.filter((m) => m.role === 'user').map((m) => m.text.trim() || '(photo)').join('\n'),
      spec_json: JSON.stringify(result.spec),
      token: result.spec.token,
      created_at: now(),
      expires_at: result.spec.expiresAt,
    });
    const order = viewOrder(db.get('SELECT * FROM orders WHERE id = ?', id));
    order.costHbar = await costOf(result.spec);
    order.capHbar = result.spec.maxPriceTinybar === null ? maxToHbar(await capOf(result.spec)) : null;
    // Hedera only delivers an NFT to a wallet associated with its collection.
    order.needsAssociation = !(await mirror.canReceive(req.accountId, result.spec.token).catch(() => true));
    res.json({ status: 'ready', message: result.message, photos: result.photos, steps: result.steps, reasoning: result.reasoning, order, aiShare });
  });

  /**
   * What the order needs in the allowance: its maximum for each NFT or, with no maximum,
   * what the cheapest that fit cost now. Null when nothing fits yet.
   */
  /** The prices of the cheapest listings that fit the order now, as many as it buys. */
  async function fitting(spec) {
    const at = Math.max(now(), spec.startsAt ?? 0);
    return (await market.getListings(spec.token).catch(() => []))
      .filter((l) => quickReject(spec, l, at) === null)
      .map((l) => l.priceTinybar)
      .sort((x, y) => x - y)
      .slice(0, spec.quantity);
  }

  async function costOf(spec) {
    if (spec.maxPriceTinybar !== null) return tinybarToHbar(spec.maxPriceTinybar) * spec.quantity;
    const fit = await fitting(spec);
    return fit.length ? tinybarToHbar(fit.reduce((sum, p) => sum + p, 0)) : null;
  }

  /**
   * "Whatever it costs" means at today's prices: up to the dearest of the cheapest ones that fit,
   * plus a quarter, so a listing at a hundred times the floor is never bought by surprise.
   */
  async function capOf(spec) {
    const fit = await fitting(spec);
    return fit.length ? Math.ceil((fit.at(-1) * ANY_PRICE_MARGIN) / 1e8) * 1e8 : null;
  }

  /** The confirmation. `mode` changes who decides, and `replaces` ends the order being changed. */
  api.post('/orders/:id/confirm', async (req, res) => {
    const order = ownOrder(req);
    if (order.status !== 'draft') throw new HttpError(409, 'This order was already confirmed.');
    const spec = JSON.parse(order.spec_json);
    if (spec.maxPriceTinybar === null) {
      spec.maxPriceTinybar = await capOf(spec);
      if (spec.maxPriceTinybar === null) throw new HttpError(409, 'Nothing that fits is for sale now, so tell Sharkly the most you would pay.');
      spec.anyPrice = true;
    }
    const mode = req.body?.mode ?? spec.mode ?? 'study';
    if (!['direct', 'study'].includes(mode)) throw new HttpError(400, 'Choose how to buy.');
    if (mode === 'direct' && !canBuyDirectly(spec)) throw new HttpError(409, 'This order has something only a study can judge.');
    const replaced = req.body?.replaces
      ? db.get(`SELECT * FROM orders WHERE id = ? AND account_id = ? AND status IN ${LIVE_STATES}`, String(req.body.replaces), req.accountId)
      : null;
    if (replaced) {
      // A changed order carries what the old one already bought, so "buy 3" stays 3 in all.
      const { n } = db.get(`SELECT COUNT(*) n FROM purchases WHERE order_id = ? AND state NOT IN ('failed','refunded','created')`, replaced.id);
      spec.alreadyBought = n + (JSON.parse(replaced.spec_json).alreadyBought ?? 0);
      if (spec.alreadyBought >= spec.quantity) throw new HttpError(409, `That order already bought ${spec.alreadyBought}, as many as this one asks for. Raise the quantity to buy more.`);
    }
    db.tx(() => {
      if (replaced) db.run(`UPDATE orders SET status = 'cancelled' WHERE id = ?`, replaced.id);
      const { n } = db.get(`SELECT COUNT(*) n FROM orders WHERE account_id = ? AND status IN ${LIVE_STATES}`, req.accountId);
      if (n >= config.limits.activeOrdersPerUser) {
        throw new HttpError(409, `You can have ${config.limits.activeOrdersPerUser} open orders. Cancel one first.`);
      }
      const chatId = typeof req.body?.chatId === 'string' ? req.body.chatId.slice(0, 64) : null;
      db.run(`UPDATE orders SET status = 'active', confirmed_at = ?, spec_json = ?, chat_id = COALESCE(?, chat_id) WHERE id = ?`, now(), JSON.stringify({ ...spec, mode }), chatId, order.id);
    });
    if (replaced) record(replaced, 'order_cancelled', { replacedBy: order.id });
    const view = viewOrder(ownOrder(req));
    record(order, 'rule_confirmed', { rule: order.rule_text, order: view.spec });
    engine.scanNow(order);
    // The agent associates the collection now, so a purchase hours later does not wait for it.
    chain?.ensureAssociated(spec.token).catch((err) => record(order, 'association_failed', { reason: err.message }));
    res.json({ order: view });
  });

  /** To change an order: a draft with the same conditions, in the chat where it was agreed. */
  api.post('/orders/:id/redraft', async (req, res) => {
    const old = ownOrder(req);
    if (!['active', 'paused'].includes(old.status)) throw new HttpError(409, 'Only an open order can be changed.');
    const id = randomUUID();
    db.run(`DELETE FROM orders WHERE account_id = ? AND status = 'draft'`, req.accountId);
    db.insert('orders', {
      id,
      account_id: req.accountId,
      status: 'draft',
      rule_text: old.rule_text,
      spec_json: old.spec_json,
      token: old.token,
      created_at: now(),
      expires_at: old.expires_at,
      chat_id: old.chat_id,
    });
    const order = viewOrder(db.get('SELECT * FROM orders WHERE id = ?', id));
    const spec = JSON.parse(old.spec_json);
    order.costHbar = await costOf(spec);
    order.capHbar = spec.maxPriceTinybar === null ? maxToHbar(await capOf(spec)) : null;
    order.needsAssociation = !(await mirror.canReceive(req.accountId, spec.token).catch(() => true));
    res.json({ order });
  });

  const transitions = {
    pause: { from: ['active'], to: 'paused', event: 'order_paused' },
    resume: { from: ['paused'], to: 'active', event: 'order_resumed' },
    cancel: { from: ['active', 'paused'], to: 'cancelled', event: 'order_cancelled' },
  };
  for (const [action, { from, to, event }] of Object.entries(transitions)) {
    api.post(`/orders/:id/${action}`, (req, res) => {
      const order = ownOrder(req);
      if (!from.includes(order.status)) throw new HttpError(409, 'The order is not in a state that allows this.');
      db.run('UPDATE orders SET status = ? WHERE id = ?', to, order.id);
      record(order, event);
      if (action === 'resume') engine.scanNow(order);
      res.json({ order: viewOrder(ownOrder(req)) });
    });
  }

  /** Takes an order out of the list. What is written on Hedera stays, and an open order ends first. */
  api.post('/orders/:id/delete', (req, res) => {
    const order = ownOrder(req);
    if (['active', 'paused'].includes(order.status)) {
      db.run(`UPDATE orders SET status = 'cancelled' WHERE id = ?`, order.id);
      record(order, 'order_cancelled');
    }
    db.run('UPDATE orders SET hidden = 1 WHERE id = ?', order.id);
    res.json({ deleted: true });
  });

  api.get('/orders/:id', (req, res) => {
    const order = ownOrder(req);
    res.json({
      order: viewOrder(order),
      studies: db.all('SELECT * FROM studies WHERE order_id = ? ORDER BY created_at DESC LIMIT 200', order.id).map(viewStudy),
      events: db.all('SELECT * FROM events WHERE order_id = ? ORDER BY id DESC LIMIT 500', order.id).map(viewEvent),
    });
  });

  const sendPicture = (res, type, data) => res.set({ 'Content-Type': type, 'Cache-Control': 'private, max-age=604800, immutable' }).send(data);

  /** A picture kept on Arweave, made smaller. */
  api.get('/picture/:id', async (req, res) => {
    limitPictures(req.accountId);
    const width = Number(req.query.width);
    if (!/^[\w-]{43}$/.test(req.params.id) || !PICTURE_WIDTHS.includes(width)) throw new HttpError(400, 'Unknown picture.');
    const picture = await pictures(`ar://${req.params.id}`, { width });
    if (!picture) throw new HttpError(404, 'This picture is not available.');
    sendPicture(res, picture.type, picture.data);
  });

  /** A dark veil with the exact shape of a trait cut out, to put over a picture that has it. */
  api.get('/trait-shape', async (req, res) => {
    const { token, type, value } = req.query;
    if (!/^0\.0\.\d{1,12}$/.test(token) || ![type, value].every((x) => typeof x === 'string' && x && x.length <= 120)) throw new HttpError(400, 'Unknown trait.');
    limitShapes(req.accountId);
    const png = await traitShapes.get({ token, type, value }).catch((err) => console.error(`[shape] ${err.message}`));
    if (!png) throw new HttpError(404, 'This trait cannot be told apart from the rest of the picture.');
    sendPicture(res, 'image/png', png);
  });

  // ── Selling from the wallet ────────────────────────────────────

  /** Name, picture and rarity of one NFT, asked one at a time because SentX allows one request a second. */
  api.get('/nft', async (req, res) => {
    limitMarket(req.accountId);
    const token = String(req.query.token ?? '');
    const serial = Number(req.query.serial);
    if (!/^0\.0\.\d+$/.test(token) || !Number.isInteger(serial)) return res.status(400).json({ error: 'That NFT is not valid.' });
    const nft = await market.getNft(token, serial).catch(() => null);
    res.json({ name: nft?.name ?? null, image: nft?.image ?? null, rarityRank: nft?.rarityRank ?? null });
  });

  /** Open offers that would buy this NFT now: on it, on the collection and on its traits. */
  api.get('/offers', async (req, res) => {
    limitMarket(req.accountId);
    const token = String(req.query.token ?? '');
    const serial = Number(req.query.serial);
    if (!/^0\.0\.\d+$/.test(token) || !Number.isInteger(serial)) return res.status(400).json({ error: 'That NFT is not valid.' });
    res.json({ offers: await market.getOffersFor(token, serial).catch(() => null) });
  });

  api.get('/my-nfts', async (req, res) => {
    limitMarket(req.accountId);
    // The page of NFTs is about trading, so it keeps to collections on SentX.
    res.json({ nfts: (await listings.mine(req.accountId)).filter((n) => n.onSentx !== false) });
  });

  /** SentX prepares it and it is inspected here. The wallet signs it next. */
  // Saved conversations, to come back to one with the same context.
  api.get('/chats', (req, res) => res.json({ chats: chats.list(req.accountId) }));
  api.get('/chats/:id', (req, res) => res.json({ ...chats.get(req.accountId, req.params.id), closed: fees?.closed(req.accountId, req.params.id) ?? false }));
  /** Something in this chat went through: it stays to read and takes no more messages. */
  /** The fee of a new chat, signed as a plain transfer in the wallet when there is no limit to take it from. */
  api.post('/chats/:id/fee', async (req, res) => res.json(await fees.payInWallet(req.accountId, req.params.id, String(req.body?.txId ?? ''))));
  api.post('/chats/:id/close', (req, res) => res.json(fees ? fees.close(req.accountId, req.params.id) : { closed: false }));
  api.put('/chats/:id', express.json({ limit: '9mb' }), (req, res) => res.json(chats.save(req.accountId, req.params.id, req.body ?? {})));
  api.delete('/chats/:id', (req, res) => res.json({ deleted: chats.remove(req.accountId, req.params.id) }));
  api.patch('/chats/:id', (req, res) => res.json(chats.rename(req.accountId, req.params.id, req.body?.title)));

  api.post('/listings', async (req, res) => {
    const { action = 'list', token, serial, priceHbar } = req.body ?? {};
    if (!['list', 'unlist'].includes(action)) return res.status(400).json({ error: 'Unknown action.' });
    res.json(await listings.prepare(req.accountId, { action, token: String(token ?? ''), serial: Number(serial), priceHbar: Number(priceHbar) }));
  });

  /** A send the wallet signed: written down once Hedera shows it went through. */
  api.post('/sends/record', async (req, res) => {
    if (!sends) return res.status(404).json({ error: 'Sending is not available here.' });
    res.json(await sends.record(req.accountId, req.body ?? {}));
  });

  /** Whether the wallet can receive NFTs of this collection, after it signs the association. */
  api.get('/associated', async (req, res) => {
    const token = String(req.query.token ?? '');
    if (!/^0\.0\.\d+$/.test(token)) return res.status(400).json({ error: 'That collection is not valid.' });
    res.json({ associated: await mirror.canReceive(req.accountId, token) });
  });

  /** Whether Hedera already shows the whole collection approved for SentX, after the wallet signs it. */
  api.get('/collection-approved', async (req, res) => {
    const token = String(req.query.token ?? '');
    if (!/^0\.0\.\d+$/.test(token)) return res.status(400).json({ error: 'That collection is not valid.' });
    res.json({ approved: (await mirror.getCollectionApprovals(req.accountId, config.sentxMarketAccount)).has(token) });
  });

  api.post('/listings/:id/confirm', async (req, res) => {
    const txId = req.body?.txId ? String(req.body.txId) : null;
    res.json(await listings.confirm(req.accountId, req.params.id, txId));
  });

  /** Emergency stop. It takes effect at once, before the user signs the revocation. */
  api.post('/stop', (req, res) => {
    db.run('UPDATE users SET stopped = 1 WHERE account_id = ?', req.accountId);
    audit.record({ accountId: req.accountId, type: 'agent_stopped' });
    res.json({ stopped: true });
  });
  api.post('/start', (req, res) => {
    db.run('UPDATE users SET stopped = 0 WHERE account_id = ?', req.accountId);
    audit.record({ accountId: req.accountId, type: 'agent_started' });
    res.json({ stopped: false });
  });

  /** After a change in the allowance, orders that were waiting for it look again. */
  api.post('/allowance/changed', (req, res) => {
    // The wait for allowance ends now; the next look shows it again only if it is still short.
    db.run(`UPDATE orders SET scanned = 1, status_note = NULL WHERE account_id = ? AND status = 'active' AND status_note = 'allowance_too_low'`, req.accountId);
    res.json({ ok: true });
  });

  /** Reads the topic from the mirror node, decrypts it and compares it with the database. */
  api.get('/audit/verify', async (req, res) => {
    limitVerify(req.accountId);
    const user = getUser(req.accountId);
    const expected = db.all('SELECT id FROM events WHERE account_id = ? AND hcs_seq IS NOT NULL', req.accountId).map((e) => e.id);
    if (config.dryRun || !user.topic_id) return res.json({ available: false, published: expected.length });
    const messages = await readTopic(mirror, user.topic_id);
    const entries = readEnvelopes(messages, audit.keyOf(user), user.account_id);
    const onChain = new Set(entries.map((e) => e.id));
    res.json({
      available: true,
      topicId: user.topic_id,
      published: expected.length,
      found: expected.filter((id) => onChain.has(id)).length,
      chainIntact: entries.every((e) => e.linked),
    });
  });

  api.get('/audit/key', (req, res) => {
    const user = getUser(req.accountId);
    res.attachment(`sharkly-key-${user.account_id}.json`).json({
      accountId: user.account_id,
      topicId: user.topic_id,
      network: config.network,
      key: audit.keyOf(user).toString('hex'),
      howToUse: 'node scripts/read-topic.js this-file.json',
    });
  });

  api.get('/live', (req, res) => {
    const { accountId } = req;
    res.set({ 'Content-Type': 'text/event-stream', 'X-Accel-Buffering': 'no' });
    res.flushHeaders();
    const send = (name) => (message) => {
      if (message.accountId !== accountId) return;
      const { accountId: _, ...rest } = message;
      res.write(`event: ${name}\ndata: ${JSON.stringify(rest)}\n\n`);
    };
    const handlers = { live: send('live'), event: send('event'), published: send('published'), reading: send('reading') };
    for (const [name, handler] of Object.entries(handlers)) bus.on(name, handler);
    // The market is public, so this goes to everybody.
    const open = (name) => (data) => res.write(`event: ${name}\ndata: ${JSON.stringify(data)}\n\n`);
    Object.assign(handlers, { checking: open('checking'), checked: open('checked') });
    for (const name of ['checking', 'checked']) bus.on(name, handlers[name]);
    const ping = setInterval(() => res.write(': ping\n\n'), 25_000);
    req.on('close', () => {
      clearInterval(ping);
      for (const [name, handler] of Object.entries(handlers)) bus.off(name, handler);
    });
  });

  api.use(() => {
    throw new HttpError(404, 'Not found.');
  });
  app.use('/api', api);

  if (existsSync(WEB_DIST)) {
    app.use(express.static(WEB_DIST, { index: false, maxAge: '1h' }));
    app.get('/{*path}', (req, res) => res.set('Cache-Control', 'no-cache').sendFile('index.html', { root: WEB_DIST }));
  }

  // eslint-disable-next-line no-unused-vars
  app.use((err, req, res, next) => {
    const status = err.status ?? (err instanceof AuthError || err instanceof RuleError ? 400 : 500);
    if (status >= 500) console.error(`[api] ${req.method} ${req.path}: ${err.stack ?? err}`);
    if (res.headersSent) return res.end();
    // Some errors from SentX or Hedera are worth showing as they are.
    res.status(status).json({ error: status >= 500 && !err.shown ? 'Something failed on our side. Try again in a moment.' : err.message, ...(err.code && status < 500 ? { code: err.code } : {}) });
  });
  return app;
}

/** Every message of a topic, joining the ones that were sent in chunks. */
export async function readTopic(mirror, topicId) {
  const messages = [];
  const partial = new Map();
  let after = 0;
  for (;;) {
    const page = await mirror.getTopicMessages(topicId, { after });
    for (const m of page) {
      after = m.sequence_number;
      const bytes = Buffer.from(m.message, 'base64');
      const { number = 1, total = 1, initial_transaction_id: tx } = m.chunk_info ?? {};
      if (total === 1) {
        messages.push(bytes.toString('utf8'));
        continue;
      }
      const key = `${tx?.account_id}@${tx?.transaction_valid_start}`;
      const chunks = partial.get(key) ?? [];
      chunks[number - 1] = bytes;
      partial.set(key, chunks);
      if (chunks.filter(Boolean).length === total) {
        messages.push(Buffer.concat(chunks).toString('utf8'));
        partial.delete(key);
      }
    }
    if (page.length < 100) return messages;
  }
}
