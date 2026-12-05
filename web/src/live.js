import { barHeight, openOrder } from './actions.js';
import { ago, clock, MOVEMENT, nftName, readable } from './format.js';
import { state } from './store.js';
import { coverOf, h, hbar, picture, pulseLine, titleOf } from './ui.js';

const hourLabel = (ms) => new Intl.DateTimeFormat('en', { hour: '2-digit', minute: '2-digit', hour12: false }).format(ms);

/** One bar per hour. An empty one means the agent was off. */
export function dayBars(hours, { labels = true } = {}) {
  return h('div', { class: 'day' },
    h('ol', { class: 'day-bars', role: 'img', 'aria-label': `Checks of the market in the last 24 hours: ${hours.reduce((n, x) => n + x.checks, 0)}` }, hours.map((x, i) =>
      h('li', { title: `${hourLabel(x.hour)}: ${x.checks} checks, ${x.events} movements` },
        h('span', { style: `height:${barHeight(x.checks)}%`, 'data-hour': i === hours.length - 1 ? 'now' : null })))),
    labels && h('p', { class: 'day-labels small' }, [0, 6, 12, 18].map((i) => h('span', {}, hourLabel(hours[i].hour))), h('span', {}, 'now')));
}

/** What a movement of the market meant for this person. */
function meaning(e) {
  const mine = state.orders.filter((o) => ['active', 'paused'].includes(o.status) && o.spec.token === e.token);
  if (!mine.length) return ['', ''];
  if (e.type === 'sold') return ['mine', 'Your collection, sold to somebody'];
  if (e.type === 'delisted') return ['mine', 'Your collection, no longer for sale'];
  return ['mine', e.priceHbar !== null && e.priceHbar <= Math.max(...mine.map((o) => o.spec.maxPriceHbar ?? Infinity)) ? 'Your collection and your price, checked against your order' : 'Your collection, above your price'];
}

const movement = (e) => {
  const [kind, text] = meaning(e);
  return h('li', { class: `${kind} ${e.readAt && Date.now() - e.readAt < 3000 ? 'new' : ''}` },
    picture(e.image, '', 120),
    h('div', { class: 'move-name' }, h('p', {}, nftName(e)), h('p', { class: 'small' }, e.collection ?? state.orders.find((o) => o.spec.token === e.token)?.spec.collection ?? e.token)),
    h('p', { class: 'move-type' }, MOVEMENT[e.type] ?? e.type),
    h('p', { class: 'move-price' }, e.priceHbar === null ? 'Not in HBAR' : hbar(e.priceHbar)),
    h('p', { class: 'small move-meaning' }, text),
    h('time', { class: 'small', datetime: new Date(e.at).toISOString(), title: ago(e.at) }, clock(e.at)));
};

export function waitingFor({ spec }) {
  const what = spec.serials?.length ? titleOf(spec) : spec.traits.length ? `${spec.collection} with ${spec.traits.map((t) => readable(t.values.join(' or '))).join(' and ')}` : `Any of ${spec.collection}`;
  return spec.maxPriceHbar === null ? `${what}, at any price` : `${what}, at ${hbar(spec.maxPriceHbar)} or less`;
}
export const marketNow = ({ market, scannedAt }) =>
  !market ? 'Looking at what is for sale'
    : `${market.forSale ? `${market.forSale} for sale that could fit, the cheapest at ${hbar(market.cheapestHbar)}` : 'None like it for sale'} ${scannedAt ? ` (seen ${ago(scannedAt)})` : ''}`;

export function liveView() {
  const { watch, orders, me } = state;
  const active = orders.filter((o) => o.status === 'active');
  const day = watch.hours.reduce((sum, x) => ({ checks: sum.checks + x.checks, events: sum.events + x.events }), { checks: 0, events: 0 });
  const number = (value, text, count) => h('div', {}, h('dt', {}, text), h('dd', { 'data-count': count }, value.toLocaleString('en')));
  return h('main', { class: 'page' },
    h('header', { class: 'page-head' }, h('h1', {}, 'What Sharkly is doing'), pulseLine()),
    active.length > 0 && h('section', {},
      h('h2', {}, 'What it is waiting for'),
      h('ul', { class: 'waiting-for' }, active.map((o) =>
        h('li', {}, h('button', { type: 'button', onClick: () => openOrder(o.id).catch(() => {}) },
          picture(coverOf(o.spec).image, '', 160),
          h('span', {}, h('span', { class: 'seen-name' }, waitingFor(o)), h('span', { class: 'small' }, marketNow(o)))))))),
    h('section', { class: 'watch' },
      h('dl', { class: 'numbers' },
        number(day.checks, 'Checks of SentX in 24 hours', 'checks'),
        number(day.events, 'Movements it read'),
        number(me.lastVisit.studied, 'NFTs studied since your last visit'),
        number(me.lastVisit.bought, 'NFTs bought since your last visit')),
      h('div', {},
        h('h2', {}, 'Checks per hour'),
        h('p', { class: 'small' }, `It reads the market every ${Math.round(watch.everyMs / 1000)} seconds, also when you are not here. An empty hour means it was off.`),
        dayBars(watch.hours))),
    h('section', {},
      h('h2', {}, 'Latest movements on SentX'),
      h('p', { class: 'small' }, active.length ? `It compares each one with your ${active.length === 1 ? 'order' : `${active.length} orders`}` : 'Without an active order it watches and buys nothing'),
      watch.recent.length ? h('ol', { class: 'moves' }, watch.recent.map(movement)) : h('p', { class: 'nothing' }, 'Nothing has moved since it started. The first listing, sale or price change will appear here.')),
  );
}
