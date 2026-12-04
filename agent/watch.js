// Proof that the agent is awake: every look at the market is counted, hour by hour,
// and the latest movements it read are kept. Nothing here is estimated.

const HOUR_MS = 3_600_000;
const KEEP_MS = 90 * 24 * HOUR_MS;
const RECENT = 40;
const RECENT_KEY = 'watch_recent';
const hourOf = (ms) => Math.floor(ms / HOUR_MS) * HOUR_MS;

export function createWatch({ db, market, bus, config, now = Date.now }) {
  let recent = JSON.parse(db.getKv(RECENT_KEY) ?? '[]');
  let lastAt = null;

  const add = (token, checks, events) =>
    db.run(
      `INSERT INTO watch (hour, token, checks, events) VALUES (?, ?, ?, ?)
       ON CONFLICT (hour, token) DO UPDATE SET checks = checks + excluded.checks, events = events + excluded.events`,
      hourOf(now()), token, checks, events,
    );

  async function describe(event) {
    const collection = await market.getCollection?.(event.token).catch(() => null);
    return {
      type: event.type,
      token: event.token,
      serial: event.serial,
      name: event.name,
      priceHbar: event.priceTinybar === null ? null : event.priceTinybar / 1e8,
      at: event.at * 1000,
      collection: collection?.name ?? null,
      image: collection?.image ?? null,
    };
  }

  return {
    /** With nothing read yet, the last movements give something to look at. They are not counted. */
    isEmpty: () => !recent.length,
    async seed(events) {
      recent = await Promise.all(events.slice(-RECENT).reverse().map(describe));
    },

    /** The market is being read right now. */
    checking: () => bus.emit('checking', { at: now() }),

    /** The market was read. `events` are the movements not seen before, oldest first. */
    async checked(events) {
      add('', 1, events.length);
      const byToken = new Map();
      for (const e of events) byToken.set(e.token, (byToken.get(e.token) ?? 0) + 1);
      for (const [token, n] of byToken) add(token, 0, n);
      const fresh = await Promise.all(events.slice(-RECENT).reverse().map(describe));
      if (fresh.length) {
        recent = [...fresh, ...recent].slice(0, RECENT);
        db.setKv(RECENT_KEY, JSON.stringify(recent));
        db.run('DELETE FROM watch WHERE hour < ?', now() - KEEP_MS);
      }
      lastAt = now();
      bus.emit('checked', { at: lastAt, fresh });
    },

    /** Movements read in one collection since a moment, counted by whole hours. */
    eventsIn: (token, since) => db.get('SELECT COALESCE(SUM(events), 0) n FROM watch WHERE token = ? AND hour >= ?', token, hourOf(since)).n,

    view({ since }) {
      const first = hourOf(now()) - 23 * HOUR_MS;
      const rows = new Map(db.all(`SELECT hour, checks, events FROM watch WHERE token = '' AND hour >= ?`, first).map((r) => [r.hour, r]));
      const hours = Array.from({ length: 24 }, (_, i) => {
        const hour = first + i * HOUR_MS;
        return { hour, checks: rows.get(hour)?.checks ?? 0, events: rows.get(hour)?.events ?? 0 };
      });
      return {
        lastAt,
        everyMs: config.pollMs,
        hours,
        sinceVisit: db.get(`SELECT COALESCE(SUM(checks), 0) checks, COALESCE(SUM(events), 0) events FROM watch WHERE token = '' AND hour >= ?`, hourOf(since)),
        recent,
      };
    },
  };
}
