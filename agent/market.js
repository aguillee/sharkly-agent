// Market data from SentX, cleaned up. SentX mixes numbers and numeric strings,
// and lists sales in several currencies; the rest of the code sees one shape.

import { hbarToTinybar, tinybarToHbar } from './hbar.js';
import { likeness, traitKey } from './traits.js';

const RANGES = [1, 7, 30, 90, 365];
const CATALOG_MS = 10 * 60_000;
const SUPPORTED_MS = 24 * 3600_000;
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

  let supportedList = { at: 0, tokens: null };
  /** Token ids that trade on SentX, or null when the list is not available. */
  async function getSupported() {
    if (supportedList.tokens && now() - supportedList.at < SUPPORTED_MS) return supportedList.tokens;
    const res = await sentx.getSupportedTokens().catch(() => null);
    if (res?.supportedTokenList?.length) supportedList = { at: now(), tokens: new Set(res.supportedTokenList) };
    return supportedList.tokens;
  }

  const market = {
    /**
     * Collections by name or token id, the likeliest first. Names can be incomplete
     * or misspelled: the ranking is compared loosely, and the rest of the collections
     * that SentX supports are found through the mirror node, word by word.
     */
    async searchCollections(query) {
      const q = query.trim();
      const [byToken, supported] = await Promise.all([getCatalog(), getSupported()]);
      if (/^0\.0\.\d+$/.test(q)) {
        const known = byToken.get(q);
        if (known) return [{ ...known, ranked: true, onSentx: true }];
        const token = await mirror.getToken(q);
        return token ? [{ token: q, name: token.name, supply: num(token.total_supply), ranked: false, onSentx: supported?.has(q) ?? null }] : [];
      }
      const words = [...new Set(q.split(/\s+/).filter((w) => w.length > 2).map((w) => w.replace(/s$/i, '')))].slice(0, 4);
      const score = (name) => likeness(q, name) + words.filter((w) => traitKey(name).includes(traitKey(w))).length / Math.max(1, words.length);
      const found = new Map();
      for (const c of byToken.values()) {
        if (score(c.name) >= 0.45) found.set(c.token, { ...c, ranked: true, onSentx: true });
      }
      const lists = await Promise.all([...new Set([q, ...words])].map((text) => mirror.searchNftTokens(text).catch(() => [])));
      for (const t of lists.flat()) {
        if (found.has(t.token_id) || (supported && !supported.has(t.token_id))) continue;
        found.set(t.token_id, { token: t.token_id, name: t.name, ranked: false, onSentx: supported ? true : null });
      }
      return [...found.values()].sort((a, b) => score(b.name) - score(a.name)).slice(0, 15);
    },

    /** Every ranked collection, the most traded in the last 30 days first. */
    async getRanking() {
      return [...(await getCatalog()).values()].sort((a, b) => (b.volume30d ?? 0) - (a.volume30d ?? 0));
    },

    async getCollection(token) {
      return (await getCatalog()).get(token) ?? null;
    },

    /** Whether SentX trades this collection. Unknown counts as no. */
    async isSupported(token) {
      return Boolean((await getSupported())?.has(token));
    },

    /** Picture, floor and cheapest listings, also for collections outside the ranking. */
    async getOverview(token) {
      const [known, listings] = await Promise.all([market.getCollection(token), market.getListings(token, { limit: 10 })]);
      return {
        token,
        name: known?.name ?? null,
        supply: known?.supply ?? null,
        floor: listings.length ? tinybarToHbar(listings[0].priceTinybar) : null,
        cover: known?.image ?? listings.find((l) => l.image)?.image ?? null,
        cheapest: listings.slice(0, 5).map((l) => ({ serial: l.serial, name: l.name, hbar: tinybarToHbar(l.priceTinybar), image: l.image })),
      };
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

    /** Everything one account has for sale on SentX, in HBAR, from every collection. */
    async getListingsBy(account) {
      const all = [];
      for (let offset = 0; offset < 2000; offset += PAGE) {
        const res = await sentx.getListings({ filterUserAccount: account, sortBy: 'listingDate', sortDirection: 'DESC', limit: PAGE, offset });
        const page = res.marketListings ?? [];
        all.push(...page.filter((l) => isHbar(l) && l.isAvailableForPurchase !== 0).map(normalizeListing));
        if (page.length < PAGE) break;
      }
      return all.filter((l) => !l.seller || l.seller === account);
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

    /**
     * NFTs from all over the collection, until `enough` of them pass `has`. The pages
     * are read from far apart to near, so a small sample is already a varied one.
     */
    async getNftSample(token, { has, enough, maxPages = 30 }) {
      const read = async (page) => {
        const { nfts = [] } = await sentx.getTokenNfts({ token, sortBy: 'serial', sortDirection: 'ASC', limit: PAGE, page });
        return nfts.map((n) => ({ serial: n.serialId, image: n.image, attributes: (n.attributes ?? []).map((a) => ({ type: a.trait_type, value: String(a.value) })) }));
      };
      const supply = (await market.getCollection(token))?.supply ?? num((await mirror.getToken(token))?.total_supply) ?? PAGE;
      const total = Math.max(1, Math.ceil(supply / PAGE));
      const step = [7, 11, 13, 17].find((n) => total % n) ?? 1;
      const order = Array.from({ length: total }, (_, i) => ((i * step) % total) + 1).slice(0, maxPages);
      const found = [];
      for (let i = 0; i < order.length && found.filter(has).length < enough; i += 4) {
        found.push(...(await Promise.all(order.slice(i, i + 4).map(read))).flat());
      }
      return found;
    },

    async getOffers(token, serial) {
      const res = await sentx.getOffers({ token, serialId: serial, statusFilterTypeId: 1, limit: 50 });
      return (res.response ?? [])
        .filter((o) => Number(o.serialId) === serial)
        .map((o) => ({ hbar: Number(o.offeredPrice), at: utc(o.offerDate) }));
    },

    /**
     * Every open offer that would buy this NFT now: on the NFT itself, on the whole collection,
     * and on each trait it has. Highest first, so the first one is what it can be sold for at once.
     */
    async getOffersFor(token, serial) {
      const [nft, collection, traits, own] = await Promise.all([
        market.getNft(token, serial),
        market.getCollection(token),
        market.getTraits(token).catch(() => []),
        market.getOffers(token, serial).catch(() => []),
      ]);
      const key = (type, value) => `${String(type).toLowerCase()}=${String(value).toLowerCase()}`;
      const has = new Set((nft?.attributes ?? []).map((a) => key(a.type, a.value)));
      const offers = [
        ...own.map((o) => ({ kind: 'nft', hbar: o.hbar, at: o.at })),
        ...(collection?.bestCollectionOffer ? [{ kind: 'collection', hbar: collection.bestCollectionOffer }] : []),
        ...traits.flatMap((t) => t.values
          .filter((v) => v.offer && has.has(key(t.type, v.value)))
          .map((v) => ({ kind: 'trait', trait: { type: t.type, value: v.value }, hbar: v.offer }))),
      ];
      return offers.filter((o) => o.hbar > 0).sort((a, b) => b.hbar - a.hbar);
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
