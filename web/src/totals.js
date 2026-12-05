// What Sharkly has done for everyone so far, counted from its own records.

import { h } from './dom.js';
import { hbar } from './format.js';

const n = (value) => Number(value ?? 0).toLocaleString('en');

export function totals(t, { compact = false } = {}) {
  if (!t) return null;
  const figure = (value, label) => h('li', {}, h('span', { class: 'totals-value' }, value), h('span', { class: 'small' }, label));
  return h('section', { class: `totals${compact ? ' compact' : ''}`, 'aria-label': 'Sharkly so far' },
    !compact && h('h2', {}, 'Sharkly so far'),
    h('ul', {},
      figure(n(t.people), t.people === 1 ? 'person' : 'people'),
      figure(n(t.chats), 'chats opened'),
      figure(n(t.actions), 'actions done'),
      figure(n(t.bought), 'NFTs bought'),
      figure(n(t.listed), 'listed on SentX'),
      figure(n(t.sent), 'NFTs sent'),
      !compact && figure(hbar(t.spentHbar ?? 0), 'spent on NFTs')),
    h('p', { class: 'small' }, t.simulated ? 'Counted in this simulation, where no money moves' : 'Counted from Sharkly’s records on Hedera mainnet'));
}
