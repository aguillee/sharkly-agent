// Market questions that both the studies and the chat ask.

import { findTraits, sameTrait } from './traits.js';
import { summarizeSales, tradingPatterns } from './stats.js';

const TRAIT_SALES = 60;

export function saleFigures(list, now, latest = 20) {
  return { summary: summarizeSales(list, now), patterns: tradingPatterns(list), latest: list.slice(0, latest) };
}

/** One trait: its listings figures and the real recent sales of NFTs that have it. */
export async function traitMarket(market, { token, type, value, sales, now }) {
  const [trait, ...variants] = findTraits(await market.getTraits(token), type, value);
  if (!trait) throw new Error(`There is no trait "${type}: ${value}" in this collection`);
  const recent = sales.slice(0, TRAIT_SALES);
  const withTrait = [];
  for (const sale of recent) {
    const nft = await market.getNft(token, sale.serial);
    if (nft?.attributes.some((a) => sameTrait(a.type, type) && sameTrait(a.value, value))) withTrait.push(sale);
  }
  return {
    ...trait,
    image: undefined,
    ...(variants.length ? { sameTraitWrittenDifferently: variants.map(({ image, ...v }) => v) } : {}),
    salesChecked: recent.length,
    salesWithThisTrait: withTrait.length,
    summary: summarizeSales(withTrait, now).allLoaded,
    latest: withTrait.slice(0, 10),
  };
}
