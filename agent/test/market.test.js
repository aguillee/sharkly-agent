import test from 'node:test';
import assert from 'node:assert/strict';
import { createMarket, normalizeEvent } from '../market.js';
import { collectionProblems, royaltyPercent } from '../collection-rules.js';

const HBAR = { symbol: 'HBAR', address: null };

test('events in other currencies have no HBAR price', () => {
  const event = { eventType: 'listed', token: '0.0.1', serialId: 5, price: 3.5, eventDateUnix: '1796381990', paymentToken: HBAR };
  assert.equal(normalizeEvent(event).priceTinybar, 350_000_000);
  assert.equal(normalizeEvent({ ...event, paymentToken: { symbol: 'USDC' } }).priceTinybar, null);
});

test('finds the traits of a serial even when burned serials shift the pages', async () => {
  // 950 NFTs minted up to serial 1000: every serial that is a multiple of 20 was burned.
  const all = Array.from({ length: 1000 }, (_, i) => i + 1).filter((s) => s % 20);
  let calls = 0;
  const sentx = {
    getTokenNfts: async ({ limit, page }) => {
      calls++;
      return { nfts: all.slice((page - 1) * limit, page * limit).map((s) => ({ serialId: s, name: `#${s}`, rarityRank: String(s) })) };
    },
  };
  const market = createMarket({ sentx });
  for (const serial of [1, 101, 555, 999]) assert.equal((await market.getNft('0.0.1', serial)).serial, serial);
  assert.equal(await market.getNft('0.0.1', 500), null);
  assert.ok(calls < 25, `${calls} calls`);
});

test('a listing that is no longer available is not returned', async () => {
  const listing = { nftTokenAddress: '0.0.1', nftSerialId: 9, salePrice: '42', paymentToken: HBAR, isAvailableForPurchase: 1 };
  const withListings = (marketListings) => createMarket({ sentx: { getListings: async () => ({ marketListings }) } });
  assert.equal((await withListings([listing]).getListingOf('0.0.1', 9)).priceTinybar, 4_200_000_000);
  assert.equal(await withListings([]).getListingOf('0.0.1', 9), null);
  assert.equal(await withListings([{ ...listing, isAvailableForPurchase: 0 }]).getListingOf('0.0.1', 9), null);
  assert.equal(await withListings([{ ...listing, paymentToken: { symbol: 'USDC' } }]).getListingOf('0.0.1', 9), null);
});

test('collections that would cost the user extra are refused', () => {
  const royalty = { amount: { numerator: 475, denominator: 10000 }, fallback_fee: null };
  const token = { type: 'NON_FUNGIBLE_UNIQUE', custom_fees: { fixed_fees: [], royalty_fees: [royalty] } };
  assert.deepEqual(collectionProblems(token), []);
  assert.equal(royaltyPercent(token), 4.75);
  const withFallback = { ...token, custom_fees: { fixed_fees: [], royalty_fees: [{ ...royalty, fallback_fee: { amount: 6e8 } }] } };
  assert.deepEqual(collectionProblems(withFallback), ['fallback_fee']);
  assert.deepEqual(collectionProblems({ ...token, kyc_key: {}, pause_status: 'PAUSED' }), ['paused', 'kyc']);
  assert.deepEqual(collectionProblems(null), ['not_found']);
  assert.deepEqual(collectionProblems({ type: 'FUNGIBLE_COMMON' }), ['not_nft']);
});
