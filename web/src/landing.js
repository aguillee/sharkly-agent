import { h, link } from './dom.js';
import { hbar } from './format.js';
import { icon } from './icons.js';
import { picture } from './picture.js';

// A real study made on 4 December 2026, and a real NFT with the trait of the example.
const SARTIE = 'ipfs://bafybeihrubkvelp64xlksjnqgkdyt3ye4mlertkkwgtbp3ciud3ox7ilhe/1521.png';
const DRAGON = 'ipfs://bafybeib344je2xc3z6piqi3z5yl4z7wnixkzac4xd2rnstekgfs4v65uye/Dragón%23155.png';

/** Columns of real collections that drift slowly. Decorative, so it is hidden from readers. */
function wall(collections) {
  const columns = [[], [], [], []];
  collections.slice(0, 24).forEach((c, i) => columns[i % 4].push(c));
  return h('div', { class: 'wall', 'aria-hidden': 'true' }, columns.filter((c) => c.length).map((column, i) =>
    h('div', { class: 'wall-column', style: `--i:${i}` }, [...column, ...column].map((c) =>
      h('figure', {}, picture(c.image, '', 320), h('figcaption', {}, h('span', {}, c.name), h('span', {}, hbar(c.floor))))))));
}

export function landing({ settings, collections, connect, notice }) {
  const { limits } = settings;
  const action = () => (settings.signInOpen ? connect() : h('p', { class: 'soon' }, 'Opening soon'));
  const step = (title, text, visual) =>
    h('li', { class: 'step' }, h('div', { class: 'step-visual' }, visual), h('h3', {}, title), h('p', {}, text));

  return h('div', { class: 'landing' },
    h('header', { class: 'landing-top' },
      h('span', { class: 'brand' }, h('img', { src: '/shark.png', alt: '', width: 36, height: 36 }), 'Sharkly'),
      link('https://github.com/aguillee/sharkly-agent', 'Source code', { class: 'quiet-link' }),
    ),
    h('main', {},
      h('section', { class: 'hero' },
        h('div', { class: 'hero-text' },
          h('h1', {}, 'Tell Sharkly which NFT you want'),
          h('p', { class: 'lead' }, 'It watches SentX day and night, studies every NFT that fits and buys it on Hedera when the price makes sense.'),
          action(),
          settings.signInOpen && h('p', { class: 'small' }, 'Connecting asks for a free signature that moves no funds'),
          notice,
        ),
        collections.length > 0 && wall(collections),
      ),
      h('section', {},
        h('h2', {}, 'How it works'),
        h('ol', { class: 'steps' },
          step('Ask with words or photos', 'Write it your way or paste a picture. Sharkly works out the collection and the traits, and shows you what it understood.',
            h('div', { class: 'mini-chat' },
              h('p', { class: 'says user' }, 'A Hashly dragon with the santuario shirt, up to 100 HBAR'),
              h('div', { class: 'mini-answer' }, picture(DRAGON, 'Dragon wearing the santuario shirt', 320), h('p', {}, 'This shirt? 53 dragons wear it')))),
          step('Sign a spending limit', 'One HBAR allowance covers every order. Hedera enforces it, and you can revoke it whenever you want.',
            h('div', { class: 'mini-limit' }, h('p', { class: 'small' }, 'Left to spend'), h('p', { class: 'figure' }, '100 HBAR'), h('div', { class: 'meter' }, h('span', { style: 'width:62%' })))),
          step('Read why it bought, or passed', 'Each NFT keeps its price, its estimated value and the reasons. The record is written on Hedera, encrypted with your key.',
            h('div', { class: 'mini-study' }, picture(SARTIE, 'Sartie #1521', 320),
              h('div', {}, h('p', { class: 'verdict' }, icon('x', 14), 'Passed at 104 HBAR'), h('p', { class: 'small' }, 'Seven common ones sold the day before at 100 HBAR')))),
        ),
        h('p', { class: 'small source' }, 'The third card is a real study of Sartie #1521, made on 4 December 2026'),
      ),
      h('section', { class: 'before' },
        h('h2', {}, 'Before you start'),
        h('ul', {},
          h('li', {}, h('h3', {}, 'It is an educational beta'), h('p', {}, 'NFTs can lose all their value, and an estimate can be wrong.')),
          h('li', {}, h('h3', {}, 'The agent account acts for you'), h('p', {}, 'SentX sells to the account that signs, so the HBAR and the NFT pass through the agent for a few seconds before reaching you.')),
          h('li', {}, h('h3', {}, 'There are fixed limits'), h('p', {}, `Each purchase stops at ${hbar(limits.perPurchaseHbar)} and each wallet at ${hbar(limits.perDayHbar)} a day. Sharkly charges no fee.`)),
          h('li', {}, h('h3', {}, 'Your history is encrypted'), h('p', {}, 'The server keeps a copy of your key to write for you, so whoever runs it could technically read it.')),
        ),
      ),
    ),
    h('footer', {}, 'Not affiliated with SentX or Hedera. Collection images belong to their creators.'),
  );
}

