const number = new Intl.NumberFormat('en', { maximumFractionDigits: 2 });

export const hbar = (n) => `${number.format(n)} HBAR`;
export const plain = (n) => number.format(n);

// Orders end at the end of a day in UTC.
export const date = (ms) => new Intl.DateTimeFormat('en', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' }).format(ms);
export const time = (ms) =>
  new Intl.DateTimeFormat('en', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit', hour12: false }).format(ms);

export const clock = (ms) => new Intl.DateTimeFormat('en', { hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false }).format(ms);

export const MOVEMENT = { listed: 'For sale', sold: 'Sold', delisted: 'Withdrawn', price_changed: 'New price' };

export function ago(ms) {
  const minutes = Math.round((Date.now() - ms) / 60_000);
  if (minutes < 1) return 'just now';
  if (minutes < 60) return `${minutes} min ago`;
  if (minutes < 48 * 60) return `${Math.round(minutes / 60)} h ago`;
  return `${Math.round(minutes / 1440)} days ago`;
}

export { imageUrl } from './image-url.js';

export const WAITING = {
  allowance_too_low: 'Waiting for allowance. Raise it to let Sharkly buy.',
  daily_limit: 'Reached the daily spending limit. It continues tomorrow.',
  purchase_limit: 'The price is above the beta limit per purchase.',
  study_limit: 'Reached the daily limit of studies. It continues tomorrow.',
  agent_needs_hbar: 'Purchases are on hold while the agent account is topped up.',
  order_filled: 'Finishing the last purchase.',
};

const DECISION = {
  analyst_skipped: 'Not bought',
  low_confidence: 'Not bought: the agent was not sure enough of its value',
  not_cheap_enough: 'Not bought: the price is not low enough for your rule',
  too_expensive: 'Not bought: above your maximum price',
  incoherent_value: 'Not bought: the estimate did not add up',
  above_real_prices: 'Not bought: above what this collection really sells for',
};
export const decisionText = (d) => DECISION[d?.reason] ?? 'Approved';

/** The checks made in code, one by one: [passed, name, numbers]. */
export function decisionChecks(d) {
  const c = d?.checks;
  if (!c) return [];
  const rows = [
    [c.agentSays === 'buy', 'The agent recommends it', c.agentSays === 'buy' ? 'Yes' : 'No'],
    [c.confidencePercent >= c.minConfidence, 'It is sure enough of the value', `${c.confidencePercent} % sure, at least ${c.minConfidence} % needed`],
    c.maxPriceHbar === null ? [true, 'Price', `${hbar(c.priceHbar)}, no maximum`] : [c.priceHbar <= c.maxPriceHbar, 'Within your maximum', `${hbar(c.priceHbar)} of ${hbar(c.maxPriceHbar)}`],
  ];
  if (c.ceilingHbar !== null) {
    rows.push([c.priceHbar <= c.ceilingHbar, 'The price is good', `${hbar(c.priceHbar)}, and it buys up to ${hbar(c.ceilingHbar)}${c.ceilingFrom === 'middle' ? ', the middle of its estimated value' : `, its lowest value minus ${plain(c.minDiscountPercent)} %`}`]);
  }
  if (c.realLimitHbar != null) {
    rows.push([c.priceHbar <= c.realLimitHbar, 'Real prices agree', `${hbar(c.priceHbar)}, and ${c.realLimitFrom === 'sales' ? 'the highest sale this month' : 'the cheapest one listed'} is ${hbar(c.realLimitHbar)}`]);
  }
  return rows;
}

export function discardChecks(d) {
  return [
    [true, 'Collection', 'The one you asked for'],
    d.priceHbar === null ? [false, 'Price', 'Sold in another token'] : d.maxPriceHbar && [d.priceHbar <= d.maxPriceHbar, 'Within your maximum', `${hbar(d.priceHbar)} of ${hbar(d.maxPriceHbar)}`],
    ...(d.wantedTraits ?? []).map((t) => {
      const own = d.attributes.filter((a) => a.type.toLowerCase() === t.type.toLowerCase()).map((a) => readable(a.value)).join(', ') || 'none';
      return [t.matches, readable(t.type), t.matches ? own : `It has ${own}, and you asked for ${t.values.map(readable).join(' or ')}`];
    }),
    d.maxRank && [Boolean(d.rarityRank && d.rarityRank <= d.maxRank), 'Rarity', d.rarityRank ? `Rank ${plain(d.rarityRank)}, and you asked for ${plain(d.maxRank)} or rarer` : 'SentX has no rarity rank for it'],
  ].filter(Boolean);
}

const SCAN = {
  too_expensive: 'above your maximum',
  traits_do_not_match: 'without the trait you asked for',
  not_rare_enough: 'not rare enough',
  unknown_traits: 'its traits are unknown',
  already_studied: 'already studied',
  skipped: 'studied and left',
  delivered: 'bought',
  refunded: 'bought and refunded',
  failed: 'could not be bought',
  study_failed: 'could not be studied',
  not_reached: 'not needed yet',
};
export const scanText = (result) => SCAN[result] ?? WAITING[result] ?? 'left for later';

export const TOOLS = {
  get_nft: 'This NFT and its past sales',
  get_recent_sales: 'Recent sales of the collection',
  get_trait_market: 'Market for a trait',
  get_listing_depth: 'Other listings near this price',
  get_collection_trend: 'Collection trend and best offer',
};

/** What the chat is doing while it reads a rule: [text, detail]. */
export function readingText({ tool, input = {} }) {
  switch (tool) {
    case 'search_collections': return `Searching for “${input.query}”`;
    case 'get_traits': return 'Reading the traits of the collection';
    case 'show_trait': return `Looking at “${input.value}”`;
    case 'show_collection': return 'Looking at the collection';
    case 'show_nft': return `Looking at #${input.serial}`;
    case 'get_sales': return input.serial ? `Reading the past sales of #${input.serial}` : input.trait ? `Reading the sales with “${input.trait.value}”` : 'Reading the latest sales';
    case 'get_listings': return input.trait ? `Looking at what is for sale with “${input.trait.value}”` : 'Looking at what is for sale';
    case 'get_offers': return `Looking at the offers for #${input.serial}`;
    case 'get_collection_trend': return 'Looking at the trend of the collection';
    case 'get_top_collections': return 'Looking at the most traded collections';
    case 'my_activity': return 'Looking at your orders';
    case 'get_hbar_price': return 'Checking the price of HBAR';
    case 'check_receiver': return `Checking that ${input.account} can receive it`;
    case 'my_nfts': return input.collection ? `Looking for “${input.collection}” in your wallet` : 'Reading your wallet';
    case 'offers_for_my_nft': return `Looking at the offers for your #${input.serial}`;
    default: return 'Looking it up';
  }
}

export const PURCHASE = {
  created: 'Checking that it is still for sale',
  pulling: 'Taking the exact price from your allowance',
  funded: 'Preparing the purchase on SentX',
  buying: 'Buying on SentX',
  bought: 'Bought. Sending it to you',
  delivering: 'On its way to your wallet',
  delivered: 'Sent to your wallet',
  refund_due: 'The purchase failed. Returning your HBAR',
  refunding: 'Returning your HBAR',
  refunded: 'Purchase failed. Your HBAR was returned',
  failed: 'Not bought. No money moved',
};

/** Some collections already write the serial in the name. */
export const nftName = ({ name, serial }) =>
  String(name ?? '').includes('#') ? name : [name, `#${serial}`].filter(Boolean).join(' ');

/** "camiseta_santuario" reads better as "camiseta santuario". */
export const readable = (text) => String(text).replace(/_/g, ' ');

export function discardText({ reason, trait, maxPriceHbar, rank, maxRank }) {
  switch (reason) {
    case 'traits_do_not_match':
      return `${readable(trait.type)} is “${readable(trait.has ?? 'none')}” and you asked for “${trait.wanted.map(readable).join('” or “')}”`;
    case 'too_expensive': return `Above your maximum of ${hbar(maxPriceHbar)}`;
    case 'not_rare_enough': return rank ? `Its rarity rank is ${plain(rank)} and you asked for ${plain(maxRank)} or rarer` : 'SentX has no rarity rank for it';
    case 'not_hbar': return 'It is sold in another token';
    default: return 'SentX has no traits for it yet';
  }
}

/** Timeline entries: [title, detail]. Null hides the ones that have their own card. */
export function eventText({ type, data }) {
  const nft = data.serial ? nftName(data) : '';
  switch (type) {
    case 'rule_confirmed': return ['You confirmed the order', null];
    case 'order_paused': return ['You paused the order', null];
    case 'order_resumed': return ['You resumed the order', null];
    case 'order_cancelled': return [data.replacedBy ? 'You changed the rule and this order ended' : 'You cancelled the order', null];
    case 'order_expired': return ['The order reached its end date', null];
    case 'order_completed': return ['Order completed', null];
    case 'order_waiting': return ['Waiting', WAITING[data.reason] ?? data.reason];
    case 'agent_stopped': return ['You stopped the agent', null];
    case 'agent_started': return ['You started the agent again', null];
    case 'scan':
      return [
        `Looked at ${data.listings} NFTs already for sale`,
        data.listings ? `The cheapest costs ${hbar(data.cheapestHbar)}. ${data.withinPrice} within your price${data.direct ? '' : `, ${data.studied} studied`}.` : 'None for sale right now.',
      ];
    case 'listing_discarded': return [`Saw ${nft}${data.priceHbar === null ? '' : ` at ${hbar(data.priceHbar)}`} and left it`, discardText(data)];
    case 'match': return [`${nft} at ${hbar(data.priceHbar)} meets your order`, 'You had already decided, so it goes straight to buying.'];
    case 'study': return [`Studied ${nft} at ${hbar(data.priceHbar)}${data.decision?.buy ? ' and approved it' : ' and did not buy it'}`, data.headline];
    case 'funds_received': return [`Took ${hbar(data.priceHbar)} from your allowance for ${nft}`, null];
    case 'nft_bought': return [`Bought ${nft} on SentX`, null];
    case 'nft_sent': return [`Sent ${nft} to ${data.to}`, data.memo ? `Memo: “${data.memo}”` : null];
    case 'nft_airdropped': return [`Airdropped ${nft} to ${data.to}`, 'If they could not hold it yet, it waits until they accept it in their wallet.'];
    case 'nft_send_scheduled': return [`Scheduled ${nft} for ${data.to}`, data.at ? `Hedera sends it by itself on ${new Date(data.at).toLocaleString()}.` : null];
    case 'nft_delivered': return [`Sent ${nft} to your wallet`, 'If you do not see it, open the pending airdrops in your wallet and claim it.'];
    case 'delivery_failed': return [`Could not deliver ${nft} yet`, 'The NFT is safe in the agent account. Sharkly keeps trying.'];
    case 'sale_failed': return [`The purchase of ${nft} failed`, /not enough balance/i.test(data.reason) ? 'SentX had not seen the money in the agent account yet. Your HBAR is being returned.' : 'Your HBAR is being returned.'];
    case 'refunded': return [`Returned ${hbar(data.priceHbar)} to you`, null];
    case 'purchase_retried': return [`Trying to buy ${nft} again`, 'It is still for sale and your HBAR was returned.'];
    case 'purchase_failed': return [`${nft} could not be bought`, 'No money moved.'];
    case 'purchase_cancelled': return ['Purchase cancelled before it started', WAITING[data.reason] ?? null];
    case 'sale_not_confirmed_by_sentx': return ['SentX did not confirm the sale by itself', 'The sale is valid on Hedera and delivery continues.'];
    default: return [type, null];
  }
}

/** Seconds for a step, short: "0.8s", "12s", "1m 04s". */
export const took = (ms) => {
  if (!Number.isFinite(ms)) return '';
  const s = ms / 1000;
  if (s < 10) return `${s.toFixed(1)}s`;
  if (s < 60) return `${Math.round(s)}s`;
  return `${Math.floor(s / 60)}m ${String(Math.round(s % 60)).padStart(2, '0')}s`;
};
