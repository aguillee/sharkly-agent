// How much of the model each account used today, so a few accounts cannot use up the
// Anthropic budget for everyone. Counted in tokens, with output weighing more than input,
// the way it is billed.

export class SpendError extends Error {
  constructor(message) {
    super(message);
    this.status = 429;
  }
}

const dayOf = (t) => new Date(t).toISOString().slice(0, 10);

/** One number per answer: input, output five times over, and cached input at a tenth. */
export const unitsOf = (usage) => Math.round((usage?.input ?? 0) + 5 * (usage?.output ?? 0) + (usage?.cached ?? 0) / 10);

export function createSpend({ db, limits, now = Date.now }) {
  const used = (accountId) => db.get('SELECT COALESCE(SUM(units), 0) n FROM ai_spend WHERE account_id = ? AND day = ?', accountId, dayOf(now())).n;
  const usedByAll = () => db.get('SELECT COALESCE(SUM(units), 0) n FROM ai_spend WHERE day = ?', dayOf(now())).n;

  return {
    /** Throws when this account, or Sharkly as a whole, has used today's share. */
    check(accountId) {
      if (used(accountId) >= limits.aiUnitsPerUserDay) throw new SpendError('You have used today\'s share of the AI for your account. It comes back tomorrow (UTC).');
      if (usedByAll() >= limits.aiUnitsPerDay) throw new SpendError('Sharkly has used today\'s AI budget for everyone. It comes back tomorrow (UTC).');
    },

    add(accountId, usage) {
      const units = unitsOf(usage);
      if (!units) return;
      db.run(
        `INSERT INTO ai_spend (account_id, day, units) VALUES (?, ?, ?)
         ON CONFLICT (account_id, day) DO UPDATE SET units = units + excluded.units`,
        accountId, dayOf(now()), units,
      );
    },

    used,

    /** How much of today's share this account has used, from 0 to 100. */
    share: (accountId) => Math.min(100, Math.round((100 * used(accountId)) / limits.aiUnitsPerUserDay)),
  };
}
