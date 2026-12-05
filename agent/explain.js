// What each lookup returned, reduced to the figures a person can check.
// Kept next to the reason for the lookup, in the panel and on Hedera.

const has = (v) => v !== null && v !== undefined;
const hbar = (n) => (has(n) ? `${Math.round(n * 100) / 100} HBAR` : null);

const yesNo = (v) => (v === undefined ? undefined : v ? 'Yes' : 'No');

const READERS = {
  check_receiver: (r) => [
    ['Account exists', r.valid === false ? 'No, not an account id' : yesNo(r.exists !== false)],
    ['Can take it now', yesNo(r.canTakeItNow)],
    ['On a date', r.works && yesNo(r.works.onADate)],
  ],
  my_nfts: (r) => [
    ['NFTs in the wallet', r.total],
    ['Collections', r.collections?.length],
    ['Found', r.collections?.length === 1 ? `${r.collections[0].collection}: ${r.collections[0].count}` : undefined],
  ],
  get_nft: (r) => [
    ['Rarity rank', r.rarityRank],
    ['Its last sale', r.ownSales?.[0] && `${hbar(r.ownSales[0].hbar)} on ${r.ownSales[0].at.slice(0, 10)}`],
    ['Times sold', r.ownSales?.length],
    ['Best open offer', hbar(r.openOffers?.length ? Math.max(...r.openOffers.map((o) => o.hbar)) : null) ?? 'None'],
    ...(r.attributes ?? []).map((a) => [a.type, a.value]),
  ],
  get_recent_sales: (r) => [
    ['Sales in 7 days', r.summary?.last7Days.sales],
    ['Middle price, 7 days', hbar(r.summary?.last7Days.medianHbar)],
    ['Sales in 30 days', r.summary?.last30Days.sales],
    ['Middle price, 30 days', hbar(r.summary?.last30Days.medianHbar)],
    ['Lowest, 30 days', hbar(r.summary?.last30Days.lowestHbar)],
    ['Different buyers', r.patterns?.uniqueBuyers],
    ['Bought by the top buyer', has(r.patterns?.topBuyerSharePercent) ? `${r.patterns.topBuyerSharePercent} %` : null],
    ['Wallets trading back and forth', has(r.patterns?.salesBetweenWalletsThatAlsoTradedBackPercent) ? `${r.patterns.salesBetweenWalletsThatAlsoTradedBackPercent} %` : null],
    ['Latest sales', r.latest?.slice(0, 5).map((s) => Math.round(s.hbar * 100) / 100).join(', ')],
  ],
  get_trait_market: (r) => [
    ['NFTs with it', r.count],
    ['For sale', r.listed],
    ['Cheapest for sale', hbar(r.floor)],
    ['Offer for the trait', hbar(r.offer)],
    ['Recent sales with it', has(r.salesWithThisTrait) ? `${r.salesWithThisTrait} of the last ${r.salesChecked}` : null],
    ['Middle price', hbar(r.summary?.medianHbar)],
  ],
  get_listing_depth: (r) => [
    ['Cheapest for sale', r.cheapestHbar?.slice(0, 6).join(', ')],
    ['At this price or less', r.listedAtOrBelowThisPrice],
    ['Up to 10 % above', r.listedUpTo10PercentAbove],
    ['Up to 25 % above', r.listedUpTo25PercentAbove],
    ['Most from one seller', r.mostListingsFromOneSellerAmongCheapest30],
  ],
  get_collection_trend: (r) => [
    ['Floor now', hbar(r.floor)],
    ['Floor yesterday', hbar(r.floor24hAgo)],
    ['Floor 7 days ago', hbar(r.floor7dAgo)],
    ['Floor 30 days ago', hbar(r.floor30dAgo)],
    ['Best collection offer', hbar(r.bestCollectionOffer)],
    ['For sale', r.listed],
    ['Owners', r.owners],
    ['Traded in 30 days', hbar(r.volume30d)],
    ['Note', r.note && 'Outside the SentX ranking, so there is no trend'],
  ],
  // The order chat
  search_collections: (r) => [['Found', r.slice?.(0, 4).map((c) => c.name).join(', ') || 'Nothing with that name']],
  get_traits: (r) => [['Groups', r.length], ['Values', r.reduce?.((n, t) => n + t.values.length, 0)]],
  show_trait: (r) => (r.matches
    ? [['Found', r.matches.map((m) => `${m.type}: ${m.value}`).join(', ')], ['NFTs with it', r.matches[0].count], ['For sale', r.matches[0].listed], ['Cheapest', hbar(r.matches[0].floor)]]
    : [['Found', 'No, trying something similar']]),
  show_collection: (r) => [['Name', r.name], ['Floor', hbar(r.floor)], ['Supply', r.supply]],
  show_nft: (r) => (r.serial ? [['Name', r.name], ['Rarity rank', r.rarityRank], ...(r.attributes ?? []).map((a) => [a.type, a.value])] : [['Found', 'No']]),
  get_sales: (r) => READERS[r.summary?.last7Days ? 'get_recent_sales' : 'get_trait_market'](r),
  get_listings: (r) => [['For sale', r.forSale], ['Cheapest', r.cheapest?.slice(0, 6).map((l) => l.hbar).join(', ')]],
  get_offers: (r) => [['Open offers', r.length], ['Best', hbar(r.length ? Math.max(...r.map((o) => o.hbar)) : null)]],
  get_top_collections: (r) => [['Most traded', r.slice?.(0, 4).map((c) => c.name).join(', ')]],
  my_activity: (r) => [['Orders', r.orders?.length], ['Latest results', r.latest?.length]],
  get_hbar_price: (r) => [['One HBAR', `$${r.usd.toFixed(4)}`]],
};

/** @returns [[label, value]], empty when there is nothing to show */
export function explainLookup(tool, result) {
  try {
    const data = result?.blocks ? JSON.parse(result.blocks[0].text) : result;
    return (READERS[tool]?.(data) ?? [])
      .filter(([, value]) => has(value) && value !== '' && value !== false)
      .map(([label, value]) => [label, String(value).slice(0, 160)])
      .slice(0, 16);
  } catch {
    return [];
  }
}
