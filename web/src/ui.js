// Small pieces that every view uses.

import { act } from './actions.js';
import { h, link } from './dom.js';
import { date, hbar, nftName, plain, readable, readingText, time, took } from './format.js';
import { icon } from './icons.js';
import { picture } from './picture.js';
import { state } from './store.js';

export const explorer = (kind, id) => `https://hashscan.io/${state.settings.network}/${kind}/${encodeURIComponent(id)}`;

export const button = (text, onClick, { kind = '', name, iconName, ...props } = {}) =>
  h('button', { class: `button ${kind}`, type: 'button', onClick, disabled: Boolean(state.busy), ...props },
    iconName && icon(iconName, 16), state.busy && state.busy === name ? 'One moment…' : text);

export const iconButton = (name, label, onClick, props = {}) =>
  h('button', { class: 'icon-button', type: 'button', 'aria-label': label, title: label, onClick, ...props }, icon(name));

export const notice = () => state.notice && h('p', { class: `notice ${state.notice.kind}`, role: 'status' }, state.notice.text);

const plainPictures = new Set(); // where the trait cannot be told apart

/**
 * The whole picture when the NFT matters. When one trait matters, all the rest goes dark
 * and only the exact shape of the trait stays as it is. `trait` is { token, type, value }.
 */
export function spotlight(image, trait, alt = '', width = 800) {
  const veil = trait && `/api/trait-shape?${new URLSearchParams(trait)}`;
  return h('div', { class: 'spotlight' }, picture(image, alt, width),
    veil && !plainPictures.has(veil) && h('img', {
      class: 'veil', src: veil, alt: '', draggable: 'false',
      onLoad: (e) => e.target.classList.add('ready'),
      onError: (e) => { plainPictures.add(veil); e.target.remove(); },
    }));
}

/** The figures of a lookup in one line. */
export const sawLine = (saw) => saw?.length > 0 && h('p', { class: 'small' }, saw.map(([k, v]) => `${k}: ${readable(v)}`).join(' · '));
/** The same figures as a small table. */
export const sawTable = (saw) => saw?.length > 0 && h('dl', { class: 'saw' }, saw.map(([k, v]) => h('div', {}, h('dt', {}, k), h('dd', {}, readable(v)))));
export const numbered = (items) => h('ol', { class: 'reasoning' }, items.map((x) => h('li', {}, x)));
export const checkList = (rows) => h('ul', { class: 'checks' }, rows.map(([ok, name, text]) =>
  h('li', { class: ok ? 'ok' : 'no' }, icon(ok ? 'check' : 'x', 16), h('div', {}, h('h4', {}, name), h('p', { class: 'small' }, text)))));

export { took };

/** Each lookup as a run: done, what it was, what it found, and how long it took. */
export const lookups = (steps) => h('ul', { class: 'reading' }, steps.map((x) =>
  h('li', {}, h('span', { class: 'run-mark done' }, icon('check', 12)),
    h('div', {}, h('span', { class: 'run-name' }, readingText(x)), sawLine(x.saw)),
    x.ms != null && h('span', { class: 'run-time' }, took(x.ms)))));

/** A small grid of dots that breathes in a wave: the agent is thinking. */
export const thinkingDots = () => h('span', { class: 'think-grid', 'aria-hidden': 'true' }, Array.from({ length: 9 }, (_, i) => h('i', { style: `--i:${i}` })));

export const understanding = ({ reasoning = [], steps = [] }) => [
  reasoning.length > 0 && numbered(reasoning),
  steps.length > 0 && lookups(steps),
];

const folds = new Set();
/** A fold that stays as the person left it when the page is redrawn. */
export const foldable = (id, title, content) =>
  h('details', { 'data-fold': id, open: folds.has(id), onToggle: (e) => folds[e.target.open ? 'add' : 'delete'](id) }, h('summary', {}, title), content);

const traitText = (t) => readable(`${t.type}: ${t.values.join(' or ')}`);
const MODE = { direct: 'As soon as one fits', study: 'After studying each one' };

export function facts(spec, { mode = spec.mode, sayMode = true } = {}) {
  const fact = (term, value) => h('div', {}, h('dt', {}, term), h('dd', {}, value));
  return h('dl', { class: 'facts' },
    spec.serials?.length > 0 && fact(spec.serials.length > 1 ? 'Only these NFTs' : 'Only this NFT', spec.serials.map((n) => `#${n}`).join(', ')),
    spec.traits.length > 0 && fact(spec.traits.length > 1 ? 'Traits' : 'Trait', spec.traits.map(traitText).join(', ')),
    spec.seller && fact('Seller', `Only ${spec.seller}`),
    spec.maxRarityRank && fact('Rarity', `Rank ${plain(spec.maxRarityRank)} or rarer`),
    fact('Pays up to', spec.maxPriceHbar === null ? 'Any price' : hbar(spec.maxPriceHbar)),
    fact('How many', String(spec.quantity)),
    sayMode && mode && fact('Buys', MODE[mode]),
    mode !== 'direct' && fact('Price', spec.minDiscountPercent ? `${plain(spec.minDiscountPercent)} % below its value` : 'Fair for its value'),
    spec.startsAt && fact('Starts', time(spec.startsAt)),
    fact('Until', date(spec.expiresAt)),
    spec.preferences && fact('Also', spec.preferences),
  );
}

/** What the order is for: one NFT, one trait or the collection. */
export function coverOf(spec) {
  const named = spec.named?.find((n) => n.image);
  if (named) return { image: named.image, trait: null };
  const trait = spec.traits.find((t) => t.image);
  const exact = trait && (trait.exact?.[0] ?? { type: trait.type, value: trait.values[0] });
  return trait ? { image: trait.image, trait: { token: spec.token, type: exact.type, value: exact.value } } : { image: spec.image, trait: null };
}
export const titleOf = (spec) => (spec.named?.length === 1 ? nftName(spec.named[0]) : spec.collection);

export const pulseLine = () =>
  h('p', { class: 'pulse', 'data-pulse': 'on' }, h('span', { class: 'pulse-dot' }), h('span', { 'data-pulse-text': '' }));

export { act, h, hbar, icon, link, picture };
