import { h, link } from './dom.js';
import { hbar } from './format.js';
import { picture } from './picture.js';
import { totals } from './totals.js';

export function landing({ settings, collections, connect, notice, counts }) {
  const { limits } = settings;
  const action = () => (settings.signInOpen ? connect() : h('p', { class: 'soon' }, 'Opening soon'));
  const way = (title, asked, text) => h('li', {}, h('h3', {}, title), h('p', { class: 'says' }, asked), h('p', { class: 'soft' }, text));
  const point = (title, text) => h('li', {}, h('h3', {}, title), h('p', { class: 'soft' }, text));

  return h('div', { class: 'landing' },
    h('header', { class: 'landing-top' },
      h('span', { class: 'brand' }, h('img', { src: '/sharkly-icon.png', alt: '', width: 36, height: 36 }), 'Sharkly'),
      h('nav', { class: 'top-links' },
        settings.publicRecord && link(`https://hashscan.io/${settings.network}/topic/${settings.publicRecord}`, 'Every purchase on Hedera'),
        link('https://github.com/aguillee/sharkly-agent', 'Source code'))),
    h('main', {},
      h('section', { class: 'hero' },
        h('div', {},
          h('h1', {}, 'Your agent for Hedera NFTs, to buy and to sell'),
          h('p', { class: 'lead' }, 'Tell it what you want in your own words or with a photo. It hunts NFTs on SentX day and night within your limit, lists yours at the price you choose and answers with real sales.'),
          action(),
          settings.signInOpen && h('p', { class: 'small' }, 'Connecting asks for a free signature that moves no funds'),
          notice),
        h('figure', { class: 'hero-hunt' },
          h('div', { class: 'spotlight' }, h('img', { class: 'picture', src: '/trait-example.webp', alt: 'A Hashly Dragon with its beer helmet lit' }), h('img', { class: 'veil ready', src: '/trait-shape-example.png', alt: '' })),
          h('figcaption', {}, h('p', { class: 'says' }, 'One with this helmet, up to 90 HBAR'), h('p', { class: 'small' }, '82 Hashly Dragons wear it')))),
      totals(counts),
      collections.length > 0 && h('section', {},
        h('h2', {}, 'On sale right now'),
        h('ul', { class: 'shelf' }, collections.slice(0, 12).map((c) =>
          h('li', {}, picture(c.image, '', 320), h('span', { class: 'shelf-name' }, c.name), h('span', { class: 'small' }, `From ${hbar(c.floor)}`))))),
      h('section', {},
        h('h2', {}, 'Ask for exactly what you need'),
        h('ul', { class: 'ways' },
          way('Buy as soon as one fits', 'A Hashly Dragon with the santuario shirt, up to 70 HBAR', 'The conditions are clear, so it buys the cheapest one that meets them the moment it appears.'),
          way('Study each one first', 'Find me a Wild Tiger that is worth its price, around 900 HBAR', 'It reads real sales, offers and similar listings, estimates what the NFT is worth and buys only at a fair price.'),
          way('Buy from one seller', 'All the Shipmunks listed by 0.0.961733 at 3 HBAR', 'SentX says who listed each NFT, so it buys only from that wallet, up to ten in one order.'),
          way('Start later', 'In two hours, buy the cheapest dragon up to 100 HBAR', 'The order waits in your own time zone and looks at the market as it is at that moment.'),
          way('Sell yours', 'Sell my dragon 1079 for 120 HBAR', 'It finds the NFT in your wallet, shows the offers that would buy it now and lists it on SentX once your wallet signs. The NFT stays with you until someone buys it.'),
          way('Sell many at once', 'Sell all my Shipmunks that are not listed at 5 HBAR', 'It leaves alone the ones already for sale and lists the rest with one signature for the whole collection, or none if SentX can already list them.'),
          way('Send them', 'Send these 10 to 0.0.961733, and the dragon on the 20th', 'A transfer when they can hold it, an airdrop they accept when not, or a Hedera scheduled send on the date you choose.'),
          way('Just ask', 'What are Hashly Dragons really selling for this month?', 'It looks it up and answers with figures. Nothing is bought or sold.'))),
      h('section', {},
        h('h2', {}, 'It works alone and you see everything'),
        h('ul', { class: 'points' },
          point('Watch it work', 'See each look at the market, every movement it reads and what it was doing while you were away.'),
          point('Sell without handing it over', 'Your wallet gives SentX permission over that one NFT, and Sharkly checks the transaction before you sign it.'),
          point('Set the limit in your wallet', 'One HBAR allowance covers all your orders. Hedera enforces it and you can revoke it at any time.'),
          point('Read every reason', 'Each NFT it bought or left keeps its price, its estimated value and the reasoning.'),
          point('Change it in the same chat', 'Change an order where you agreed it, with what it understood in front of you.'),
          point('Keep the proof', 'All of it is written on Hedera, encrypted with your own key.'))),
      h('section', {},
        h('h2', {}, 'Built on Hedera'),
        h('ul', { class: 'points' },
          point('HBAR allowance', 'Your spending limit. One signature covers every order, Hedera enforces it and you can revoke it at any time.'),
          point('Scheduled transaction', 'The limit ends by itself after 30 days. Your wallet signs it once and Hedera runs it on that date, even if Sharkly is down.'),
          point('NFT allowance', 'Selling from your wallet: SentX may move only the NFT you list, or the collection you approve once to list many.'),
          point('Token association and airdrop', 'Your wallet associates the collection before an order starts. Without it, the NFT arrives as an airdrop you accept, and the same goes for NFTs you send.'),
          point('NFT transfer and scheduled send', 'Send NFTs to any account, ten per signature, now or on a date up to 61 days ahead that Hedera runs by itself.'),
          point('Consensus Service', 'One topic per person with the encrypted history, and a public topic with every purchase the agent finished.'),
          point('Mirror node', 'Your balance, allowances, ownership, token rules and the result of every transaction, read straight from Hedera.'))),
      h('section', {},
        h('h2', {}, 'Before you start'),
        h('ul', { class: 'points' },
          point('It is an educational beta', 'NFTs can lose all their value, and an estimate can be wrong.'),
          point('The agent account acts for you', 'SentX sells to the account that signs, so the HBAR and the NFT pass through the agent for a few seconds before reaching you.'),
          limits.perPurchaseHbar
            ? point('There are fixed limits', `Each purchase stops at ${hbar(limits.perPurchaseHbar)}${limits.perDayHbar ? ` and each wallet at ${hbar(limits.perDayHbar)} a day` : ''}. Sharkly charges no fee.`)
            : point('Your wallet sets the limit', 'Sharkly spends only from the allowance you sign, and Hedera enforces it. Sharkly charges no fee.'),
          point('Your history is encrypted', 'The server keeps a copy of your key to write for you, so whoever runs it could technically read it.')))),
    h('footer', {}, 'Not affiliated with SentX or Hedera. Collection images belong to their creators.'));
}
