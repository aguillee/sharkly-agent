// Arithmetic over sales and listings. The model reasons about these numbers; it
// does not compute them.

const DAY_MS = 86_400_000;
const round = (n) => (n === null ? null : Math.round(n * 100) / 100);

export function percentile(values, p) {
  if (!values.length) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const pos = (sorted.length - 1) * p;
  const low = Math.floor(pos);
  return sorted[low] + (sorted[Math.ceil(pos)] - sorted[low]) * (pos - low);
}

export function summarizeSales(sales, now) {
  const window = (days) => sales.filter((s) => now - Date.parse(s.at) <= days * DAY_MS);
  const describe = (list) => {
    const prices = list.map((s) => s.hbar);
    return {
      sales: list.length,
      lowestHbar: round(percentile(prices, 0)),
      p25Hbar: round(percentile(prices, 0.25)),
      medianHbar: round(percentile(prices, 0.5)),
      p75Hbar: round(percentile(prices, 0.75)),
    };
  };
  return { last7Days: describe(window(7)), last30Days: describe(window(30)), allLoaded: describe(sales) };
}

/**
 * Signs that sales may not be real demand: NFTs bouncing between the same two
 * wallets, or one wallet behind most of the buying or the selling.
 */
export function tradingPatterns(sales) {
  const count = (items) => {
    const map = new Map();
    for (const item of items) map.set(item, (map.get(item) ?? 0) + 1);
    return map;
  };
  const top = (map) => Math.max(0, ...map.values());
  const share = (n) => (sales.length ? Math.round((100 * n) / sales.length) : 0);
  const pairs = new Set(sales.map((s) => `${s.seller}>${s.buyer}`));
  const roundTrips = sales.filter((s) => s.seller !== s.buyer && pairs.has(`${s.buyer}>${s.seller}`)).length;
  const buyers = count(sales.map((s) => s.buyer));
  const sellers = count(sales.map((s) => s.seller));
  return {
    sales: sales.length,
    uniqueBuyers: buyers.size,
    uniqueSellers: sellers.size,
    topBuyerSharePercent: share(top(buyers)),
    topSellerSharePercent: share(top(sellers)),
    salesBetweenWalletsThatAlsoTradedBackPercent: share(roundTrips),
    salesThroughOffersPercent: share(sales.filter((s) => s.via !== 'listing').length),
  };
}

export function listingDepth(listings, priceHbar) {
  const prices = listings.map((l) => l.priceTinybar / 1e8);
  const within = (pct) => prices.filter((p) => p <= priceHbar * (1 + pct / 100)).length;
  const sellers = new Map();
  for (const l of listings.slice(0, 30)) sellers.set(l.seller, (sellers.get(l.seller) ?? 0) + 1);
  return {
    cheapestHbar: prices.slice(0, 15),
    listingsLoaded: prices.length,
    listedAtOrBelowThisPrice: within(0),
    listedUpTo10PercentAbove: within(10),
    listedUpTo25PercentAbove: within(25),
    mostListingsFromOneSellerAmongCheapest30: Math.max(0, ...sellers.values()),
  };
}
