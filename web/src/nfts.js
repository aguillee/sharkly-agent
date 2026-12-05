import { nftKey, openNft, sellNft } from './actions.js';
import { state } from './store.js';
import { button, h, hbar, link, notice, picture } from './ui.js';

// Many collections give every NFT the same name, so the number always goes with it.
const nameOf = (n) => {
  const own = state.nftInfo[nftKey(n)]?.name;
  return own && own.includes(String(n.serial)) ? own : `${n.collection} #${n.serial}`;
};
const pictureOf = (n, width) => picture(state.nftInfo[nftKey(n)]?.image ?? n.cover, nameOf(n), width);
const priceLine = (n) => (n.listed ? (n.priceHbar ? `For sale at ${hbar(n.priceHbar)}` : 'For sale on SentX') : n.floor ? `Floor ${hbar(n.floor)}` : 'Not for sale');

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
      notice(),
      state.settings.dryRun
        ? h('p', { class: 'small' }, 'This is a simulation, so nothing is listed on SentX.')
        : [
            h('form', { class: 'row', onSubmit: submit }, input,
              button(n.listed ? 'Change the price' : 'Sell on SentX', null, { type: 'submit', kind: 'primary', name: 'sell' })),
            n.listed && h('div', { class: 'row' }, button('Stop selling', () => sellNft(n, 'unlist'), { kind: 'quiet', name: 'unsell' })),
            h('p', { class: 'small' }, 'Your wallet signs a permission for SentX over this NFT only. It stays in your wallet until someone pays your price, and you can take it down at any time.'),
          ],
      n.slug && link(`https://sentx.io/nft-marketplace/${n.slug}/${n.serial}`, 'See it on SentX')));
}

export function nftsView() {
  const { nfts, selling } = state;
  const open = nfts?.find((n) => nftKey(n) === selling);
  return h('main', { class: 'page' },
    h('header', { class: 'page-head' },
      h('h1', {}, 'Your NFTs'),
      h('p', { class: 'small' }, 'What your wallet holds in collections that trade on SentX, read from Hedera. Pick one to sell it at your price.')),
    !open && notice(),
    open && sellPanel(open),
    !nfts
      ? h('p', { class: 'small' }, 'Reading your wallet…')
      : !nfts.length
        ? h('p', { class: 'small' }, 'Your wallet has no NFTs of collections that trade on SentX.')
        : h('ul', { class: 'shelf wallet-nfts' }, nfts.map((n) =>
            h('li', { class: nftKey(n) === selling ? 'selected' : '' },
              h('button', { type: 'button', onClick: () => openNft(n) },
                pictureOf(n, 320),
                h('span', { class: 'shelf-name' }, nameOf(n)),
                h('span', { class: `small ${n.listed ? 'for-sale' : ''}` }, priceLine(n)))))));
}
