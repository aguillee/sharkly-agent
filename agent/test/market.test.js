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

test('collections are found by approximate names, inside and outside the ranking', async () => {
  const tokens = [{ token_id: '0.0.5', name: 'Hashly Dragons' }, { token_id: '0.0.6', name: 'Dragon copies' }];
  const market = createMarket({
    sentx: {
      getTopCollections: async () => ({ collections: [{ token: '0.0.1', name: 'HANGRY BARBOONS' }, { token: '0.0.2', name: 'Wild Tigers ' }] }),
      getSupportedTokens: async () => ({ supportedTokenList: ['0.0.1', '0.0.2', '0.0.5'] }),
    },
    mirror: { searchNftTokens: async (text) => tokens.filter((t) => t.name.toLowerCase().includes(text.toLowerCase())) },
  });
  const names = async (q) => (await market.searchCollections(q)).map((c) => c.name);
  assert.equal((await names('hangry baboons'))[0], 'HANGRY BARBOONS');
  assert.equal((await names('wild tiger'))[0], 'Wild Tigers');
  // Not traded on SentX, so it never appears.
  assert.deepEqual(await names('sanctuary dragons'), ['Hashly Dragons']);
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

test('the offers that would buy an NFT now come from the NFT, the collection and its own traits, highest first', async () => {
  const market = createMarket({ sentx: {} });
  market.getNft = async () => ({ attributes: [{ type: 'Alas', value: 'Electric' }, { type: 'Ojos', value: 'Gafas' }] });
  market.getCollection = async () => ({ bestCollectionOffer: 64 });
  market.getTraits = async () => [
    { type: 'ALAS', values: [{ value: 'Electric', offer: 250 }, { value: 'Fuego', offer: 300 }] },
    { type: 'Ojos', values: [{ value: 'Gafas', offer: null }] },
  ];
  market.getOffers = async () => [{ hbar: 90, at: '2026-12-05T09:00:00Z' }];
  const offers = await market.getOffersFor('0.0.1', 7);
  assert.deepEqual(offers.map((o) => [o.kind, o.hbar]), [['trait', 250], ['nft', 90], ['collection', 64]]);
  assert.deepEqual(offers[0].trait, { type: 'ALAS', value: 'Electric' });
});
