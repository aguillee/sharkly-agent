// The collections shown on the cover page: real ones, for sale right now, and
// only those Sharkly could actually buy from.

import { collectionProblems } from './collection-rules.js';

const FRESH_MS = 30 * 60_000;
const MAX = 36;

export function createShowcase({ market, mirror, now = Date.now }) {
  const buyable = new Map();
  let cache = { at: 0, list: [] };
  let loading = null;

  async function load() {
    const ranking = (await market.getRanking()).filter((c) => c.image && c.floor > 0 && c.listed > 0);
    for (const { token } of ranking) {
      if (!buyable.has(token)) buyable.set(token, !collectionProblems(await mirror.getToken(token)).length);
    }
    const list = ranking.filter((c) => buyable.get(c.token)).slice(0, MAX);
    cache = { at: now(), list: list.map(({ token, name, image, floor, listed }) => ({ token, name, image, floor, listed })) };
  }

  /** Never fails: an old list, or an empty one, is better than no page. */
  return async function showcase() {
    if (now() - cache.at > FRESH_MS) {
      loading ??= load()
        .catch((err) => console.error(`[showcase] ${err.message}`))
        .finally(() => (loading = null));
      if (!cache.list.length) await loading;
    }
    return cache.list;
  };
}
