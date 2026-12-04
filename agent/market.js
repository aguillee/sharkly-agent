// Market data from SentX, cleaned up. SentX mixes numbers and numeric strings,
// and lists sales in several currencies; the rest of the code sees one shape.

import { hbarToTinybar } from './hbar.js';

const RANGES = [1, 7, 30, 90, 365];
const CATALOG_MS = 10 * 60_000;
const PAGE = 100;

const num = (v) => (v === null || v === undefined || v === '' || !Number.isFinite(Number(v)) ? null : Number(v));
const isHbar = (item) => (item.paymentToken?.symbol ?? item.priceSymbol ?? item.salePriceSymbol) === 'HBAR';
const iso = (unix) => new Date(Number(unix) * 1000).toISOString();
/** SentX dates come as "2026-12-04 11:12:14", in UTC. */
const utc = (text) => (text ? new Date(`${text.replace(' ', 'T')}Z`).toISOString() : null);

export function normalizeEvent(e) {
  return {
    type: e.eventType,
    token: e.token,
    serial: Number(e.serialId),
    name: e.nftName ?? null,
    priceTinybar: e.price === null || !isHbar(e) ? null : hbarToTinybar(e.price),
    seller: e.sellerAddress ?? null,
    at: Number(e.eventDateUnix),
  };
}

const normalizeListing = (l) => ({
  token: l.nftTokenAddress,
  serial: Number(l.nftSerialId ?? l.serialId),
  name: l.nftName ?? null,
  image: l.nftImage ?? null,
  priceTinybar: hbarToTinybar(l.salePrice),
  seller: l.sellerAccount ?? l.sellerAddress ?? null,
  listedAt: utc(l.listingDate),
});

const normalizeSale = (s) => ({
  serial: Number(s.nftSerialId),
  hbar: Number(s.salePrice),
  at: iso(s.saleDateUnix),
  buyer: s.buyerAddress,
  seller: s.sellerAddress,
  via: s.saleMechanism ?? 'listing',
  rarityRank: num(s.rarityRank),
});

export function createMarket({ sentx, mirror, now = Date.now }) {
  let catalog = { at: 0, byToken: new Map() };
  const nftCache = new Map();

  async function getCatalog() {
    if (now() - catalog.at < CATALOG_MS) return catalog.byToken;
    const byToken = new Map();
    const pages = await Promise.all(RANGES.map((range) => sentx.getTopCollections({ range })));
    for (const { collections = [] } of pages) {
      for (const c of collections) {
        if (byToken.has(c.token)) continue;
        byToken.set(c.token, {
          token: c.token,
          name: c.name.trim(),
          image: c.imageUrl ?? c.image ?? null,
          slug: c.slug ?? null,
          supply: num(c.supply),
          owners: num(c.owners),
          listed: num(c.listed),
          floor: num(c.floor),
          floor24hAgo: num(c.floor24h),
          floor7dAgo: num(c.floor7d),
          floor30dAgo: num(c.floor1m),
          bestCollectionOffer: num(c.highestOffer),
          volume30d: num(c.volume1m),
        });
      }
    }
    catalog = { at: now(), byToken };
    return byToken;
  }

  const market = {
    /** Collections by name or token id. Names outside the SentX ranking come from the mirror node. */
    async searchCollections(query) {
      const q = query.trim().toLowerCase();
      const byToken = await getCatalog();
      if (/^0\.0\.\d+$/.test(q)) {
        const known = byToken.get(q);
        if (known) return [{ ...known, ranked: true }];
        const token = await mirror.getToken(q);
        return token ? [{ token: q, name: token.name, supply: num(token.total_supply), ranked: false }] : [];
      }
      const words = q.split(/\s+/).filter(Boolean);
      const hits = [...byToken.values()].filter((c) => words.every((w) => c.name.toLowerCase().includes(w)));
      if (hits.length) return hits.slice(0, 8).map((c) => ({ ...c, ranked: true }));
      const found = await mirror.searchNftTokens(q);
      return found.slice(0, 5).map((t) => ({ token: t.token_id, name: t.name, ranked: false }));
    },

    async getCollection(token) {
      return (await getCatalog()).get(token) ?? null;
    },

    /** HBAR listings from cheapest to most expensive, optionally with one trait. */
    async getListings(token, { trait, limit = PAGE } = {}) {
      const res = await sentx.getListings({
        token,
        sortBy: 'price',
        sortDirection: 'ASC',
        limit,
        ...(trait ? { filterTraitName: trait.type, filterTraitValue: trait.value } : {}),
      });
      return (res.marketListings ?? []).filter((l) => isHbar(l) && l.isAvailableForPurchase !== 0).map(normalizeListing);
    },

    /** The current listing of one NFT, or null when it is no longer for sale. */
    async getListingOf(token, serial) {
      for (let offset = 0; offset < 2000; offset += PAGE) {
        const res = await sentx.getListings({ token, sortBy: 'serialId', sortDirection: 'ASC', limit: PAGE, offset });
        const page = res.marketListings ?? [];
        const hit = page.find((l) => Number(l.nftSerialId ?? l.serialId) === serial);
        if (hit) return isHbar(hit) && hit.isAvailableForPurchase !== 0 ? normalizeListing(hit) : null;
        if (page.length < PAGE) return null;
      }
      return null;
    },

    async getSales(token, { serial, pages = 2 } = {}) {
      const sales = [];
      for (let page = 1; page <= pages; page++) {
        const res = await sentx.getActivity({ token, serial, activityFilter: 'Sales', amount: PAGE, page });
        const items = res.marketActivity ?? [];
        sales.push(
          ...items.filter((s) => s.saletype === 'Sold' && isHbar(s) && (s.nftCount ?? 1) === 1).map(normalizeSale),
        );
        if (items.length < PAGE) break;
      }
      return sales;
    },

    async getTraits(token) {
      const res = await sentx.getTokenTraits({ token });
      return (Array.isArray(res.traits) ? res.traits : []).map((t) => ({
        type: t.trait_type,
        values: t.values.map((v) => ({
          value: String(v.rawValue ?? v.value),
          image: v.image ?? null,
          count: num(v.count),
          listed: num(v.countListed),
          floor: num(v.floor),
          offer: num(v.traitOffer),
        })),
      }));
    },

    /**
     * Traits and rarity of one NFT. SentX only pages through the collection by
     * serial, and burned serials shift the pages, so we search for the right one.
     */
    async getNft(token, serial) {
      const cacheKey = `${token}/${serial}`;
      if (nftCache.has(cacheKey)) return nftCache.get(cacheKey);
      let low = 1;
      let high = Math.max(1, Math.ceil(serial / PAGE));
      while (low <= high) {
        const page = high - low > 2 ? Math.floor((low + high) / 2) : high;
        const { nfts = [] } = await sentx.getTokenNfts({ token, sortBy: 'serial', sortDirection: 'ASC', limit: PAGE, page });
        if (!nfts.length || serial < nfts[0].serialId) high = page - 1;
        else if (serial > nfts.at(-1).serialId) low = page + 1;
        else {
          // Keep the whole page: studying recent sales asks for many neighbours.
          if (nftCache.size > 50_000) nftCache.clear();
          for (const n of nfts) {
            nftCache.set(`${token}/${n.serialId}`, {
              serial: n.serialId,
              name: n.name,
              image: n.image,
              attributes: (n.attributes ?? []).map((a) => ({ type: a.trait_type, value: String(a.value) })),
              rarityRank: num(n.rarityRank),
            });
          }
          return nftCache.get(cacheKey) ?? null;
        }
      }
      return null;
    },

    async getOffers(token, serial) {
      const res = await sentx.getOffers({ token, serialId: serial, statusFilterTypeId: 1, limit: 50 });
      return (res.response ?? [])
        .filter((o) => Number(o.serialId) === serial)
        .map((o) => ({ hbar: Number(o.offeredPrice), at: utc(o.offerDate) }));
    },

    /** Market-wide events after `sinceUnix`, oldest first. */
    async getEventsSince(sinceUnix, { maxPages = 20 } = {}) {
      const events = [];
      let page = 1;
      while (page && page <= maxPages) {
        const res = await sentx.getMarketEvents({ since: iso(sinceUnix), limit: PAGE, page });
        events.push(...(res.events ?? []).map(normalizeEvent));
        page = res.nextPage;
      }
      return { events: events.reverse(), complete: !page };
    },
  };
  return market;
}
