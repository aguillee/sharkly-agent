// First filter, with no AI: most listings are discarded here at no cost.

import { overMax } from './hbar.js';
import { sameTrait } from './traits.js';

/** Checks that only need the listing itself. Returns a reason to discard it, or null. */
export function quickReject(spec, listing, now) {
  if (listing.token !== spec.token) return 'other_collection';
  if (spec.serials?.length && !spec.serials.includes(listing.serial)) return 'other_nft';
  if (spec.seller && listing.seller !== spec.seller) return 'other_seller';
  if (spec.startsAt && now < spec.startsAt) return 'not_started';
  if (now >= spec.expiresAt) return 'expired';
  if (listing.priceTinybar === null) return 'not_hbar';
  if (listing.priceTinybar <= 0) return 'no_price';
  if (overMax(listing.priceTinybar, spec.maxPriceTinybar)) return 'too_expensive';
  return null;
}

/** Checks that need the traits or the rarity of the NFT. */
export function traitReject(spec, nft) {
  if (!spec.traits.length && spec.maxRarityRank === null) return null;
  if (!nft) return 'unknown_traits';
  for (const { type, values } of spec.traits) {
    const ok = nft.attributes.some((a) => sameTrait(a.type, type) && values.some((v) => sameTrait(a.value, v)));
    if (!ok) return 'traits_do_not_match';
  }
  if (spec.maxRarityRank !== null && !(nft.rarityRank && nft.rarityRank <= spec.maxRarityRank)) return 'not_rare_enough';
  return null;
}
