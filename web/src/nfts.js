import { nftKey, openNft, sellNft } from './actions.js';
import { icon } from './icons.js';
import { render, state } from './store.js';
import { button, h, hbar, link, notice, picture } from './ui.js';

// Many collections give every NFT the same name, so the number always goes with it.
const nameOf = (n) => {
  const own = state.nftInfo[nftKey(n)]?.name;
  return own && own.includes(String(n.serial)) ? own : `${n.collection} #${n.serial}`;
};
const pictureOf = (n, width) => picture(state.nftInfo[nftKey(n)]?.image ?? n.cover, nameOf(n), width);
const priceLine = (n) => (n.listed ? (n.priceHbar ? `For sale at ${hbar(n.priceHbar)}` : 'For sale on SentX') : n.floor ? `Floor ${hbar(n.floor)}` : 'Not for sale');

const offerName = (o) => (o.kind === 'nft' ? 'Offer on this NFT' : o.kind === 'collection' ? 'Collection offer' : `Offer for ${o.trait.type} ${o.trait.value}`);

/** Who would buy it right now, and for how much. Accepting happens on SentX for now. */
function offersBlock(n) {
  const key = nftKey(n);
  if (!(key in state.nftOffers)) return h('p', { class: 'small' }, 'Looking for offers…');
  const offers = state.nftOffers[key];
  if (!offers) return h('p', { class: 'small' }, 'SentX did not answer about offers. Try again in a moment.');
  if (!offers.length) return h('p', { class: 'small' }, 'Nobody has an open offer for it yet, so a listing is the way to sell it.');
  const [best] = offers;
  return h('div', { class: 'offers' },
    h('p', {}, `You could sell it now for ${hbar(best.hbar)}`),
    h('ul', {}, offers.map((o) => h('li', {}, h('span', {}, offerName(o)), h('span', { class: 'offer-price' }, hbar(o.hbar))))),
    h('p', { class: 'small' }, n.slug
      ? ['Accepting an offer happens on SentX for now. ', link(`https://sentx.io/nft-marketplace/${n.slug}/${n.serial}`, 'Sell it there to the best offer')]
      : 'Accepting an offer happens on SentX for now.'));
}

function sellPanel(n) {
  const info = state.nftInfo[nftKey(n)] ?? {};
  const start = state.sellPrice ?? n.priceHbar ?? n.floor ?? '';
  const input = h('input', { id: 'sell-price', type: 'number', min: '1', step: '1', inputMode: 'numeric', 'aria-label': 'Price in HBAR', value: String(start) });
  const submit = (e) => {
    e.preventDefault();
    const price = Number(input.value);
    if (price >= 1) sellNft(n, 'list', price);
  };
  return h('section', { class: 'sell' },
    h('div', { class: 'sell-picture' }, pictureOf(n, 960)),
    h('div', { class: 'sell-form' },
      h('h2', {}, nameOf(n)),
      h('p', { class: 'small' }, [
        n.floor && `The cheapest ${n.collection} is at ${hbar(n.floor)}.`,
        info.rarityRank && ` Rarity rank ${info.rarityRank}.`,
      ].filter(Boolean).join('')),
      h('h3', { class: 'sell-label' }, 'Offers'),
      offersBlock(n),
      notice(),
      h('h3', { class: 'sell-label' }, 'List it at your price'),
      state.settings.dryRun
        ? h('p', { class: 'small' }, 'This is a simulation, so nothing is listed on SentX.')
        : [
            h('form', { class: 'row', onSubmit: submit }, input,
              button(n.listed ? 'Change the price' : 'List on SentX', null, { type: 'submit', kind: 'primary', name: 'sell' })),
            n.listed && h('div', { class: 'row' }, button('Stop selling', () => sellNft(n, 'unlist'), { kind: 'quiet', name: 'unsell' })),
            h('p', { class: 'small' }, 'Your wallet signs a permission for SentX over this NFT only. It stays in your wallet until someone pays your price, and you can take it down at any time.'),
          ],
      n.slug && link(`https://sentx.io/nft-marketplace/${n.slug}/${n.serial}`, 'See it on SentX')));

}

const searchText = (n) => `${nameOf(n)} ${n.collection} ${n.serial}`.toLowerCase();
const matches = (n, query) => query.split(/\s+/).every((word) => searchText(n).includes(word));

/** Groups the NFTs by collection, keeping the order they came in (the most valuable collection first). */
function byCollection(nfts) {
  const groups = new Map();
  for (const n of nfts) {
    if (!groups.has(n.token)) groups.set(n.token, { token: n.token, name: n.collection, floor: n.floor, nfts: [] });
    groups.get(n.token).nfts.push(n);
  }
  return [...groups.values()];
}

// Filtering happens on the page itself, so typing never loses the cursor.
function filter(value) {
  state.nftQuery = value;
  const query = value.trim().toLowerCase();
  let shown = 0;
  for (const group of document.querySelectorAll('.collection-group')) {
    let visible = 0;
    for (const li of group.querySelectorAll('li')) {
      const hit = !query || query.split(/\s+/).every((word) => li.dataset.search.includes(word));
      li.hidden = !hit;
      visible += hit;
    }
    group.hidden = visible === 0;
    // A search always opens what it finds; clearing it folds back what was folded.
    const folded = !query && state.nftFolded.has(group.dataset.token);
    group.classList.toggle('folded', folded);
    group.querySelector('.collection-head')?.setAttribute('aria-expanded', String(!folded));
    shown += visible;
  }
  const none = document.getElementById('nft-none');
  if (none) none.hidden = shown > 0;
}

const card = (n) =>
  h('li', { class: nftKey(n) === state.selling ? 'selected' : '', 'data-search': searchText(n) },
    h('button', { type: 'button', onClick: () => openNft(n) },
      pictureOf(n, 320),
      h('span', { class: 'shelf-name' }, `#${n.serial}`),
      h('span', { class: `small ${n.listed ? 'for-sale' : ''}` }, priceLine(n))));

function fold(token) {
  if (state.nftFolded.has(token)) state.nftFolded.delete(token);
  else state.nftFolded.add(token);
  render();
}

function foldAll(groups) {
  const close = !groups.every((g) => state.nftFolded.has(g.token));
  state.nftFolded = new Set(close ? groups.map((g) => g.token) : []);
  render();
}

function collections(nfts) {
  const query = (state.nftQuery ?? '').trim().toLowerCase();
  const groups = byCollection(nfts);
  const hits = (n) => !query || matches(n, query);
  return [
    h('div', { class: 'nft-tools' },
      h('label', { class: 'nft-search' },
        icon('search', 16),
        h('input', {
          type: 'search', placeholder: 'Search', 'aria-label': 'Search your NFTs by collection or number',
          value: state.nftQuery ?? '', onInput: (e) => filter(e.target.value),
        })),
      h('p', { class: 'small' }, `${nfts.length} NFTs in ${groups.length} ${groups.length === 1 ? 'collection' : 'collections'}`),
      groups.length > 1 && h('button', { type: 'button', class: 'quiet-link', onClick: () => foldAll(groups) },
        groups.every((g) => state.nftFolded.has(g.token)) ? 'Open all' : 'Fold all')),
    h('div', { class: 'collection-list' }, groups.map((g) => {
      const visible = g.nfts.filter(hits).length;
      const folded = !query && state.nftFolded.has(g.token);
      return h('section', { class: `collection-group${folded ? ' folded' : ''}`, 'data-token': g.token, hidden: visible === 0 },
        h('button', { type: 'button', class: 'collection-head', 'aria-expanded': String(!folded), onClick: () => fold(g.token) },
          picture(g.nfts[0].cover ?? state.nftInfo[nftKey(g.nfts[0])]?.image, '', 64),
          h('span', { class: 'collection-name' }, g.name),
          h('span', { class: 'small' }, [`${g.nfts.length} ${g.nfts.length === 1 ? 'NFT' : 'NFTs'}`, g.floor && `floor ${hbar(g.floor)}`].filter(Boolean).join(' · ')),
          h('span', { class: 'chevron' }, icon('chevron', 18))),
        h('ul', { class: 'shelf wallet-nfts' }, g.nfts.map((n) => {
          const li = card(n);
          li.hidden = !hits(n);
          return li;
        })));
    })),
    h('p', { class: 'small', id: 'nft-none', hidden: nfts.some(hits) }, 'Nothing in your wallet matches that.'),
  ];
}

export function nftsView() {
  const { nfts, selling } = state;
  const open = nfts?.find((n) => nftKey(n) === selling);
  return h('main', { class: 'page' },
    h('header', { class: 'page-head' },
      h('h1', {}, 'Your NFTs'),
      h('p', { class: 'small' }, 'What your wallet holds in collections that trade on SentX, read from Hedera. You can also sell from the chat: say which one and at what price.')),
    !open && notice(),
    open && sellPanel(open),
    !nfts
      ? h('p', { class: 'small' }, 'Reading your wallet…')
      : !nfts.length
        ? h('p', { class: 'small' }, 'Your wallet has no NFTs of collections that trade on SentX.')
        : collections(nfts));
}
