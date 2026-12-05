import { approveAndConfirm, attach, confirmDraft, newChat, nftKey, sellAllFromChat, sellFromChat, send, sendFromChat, suggest } from './actions.js';
import { get } from './api.js';
import { date, readable, time } from './format.js';
import { photoSrc, pictureFiles } from './photos.js';
import { render, state } from './store.js';
import { button, coverOf, explorer, facts, foldable, h, hbar, icon, iconButton, link, lookups, picture, pulseLine, spotlight, titleOf, understanding } from './ui.js';

const EXAMPLES = [
  ['Buy it as soon as it fits', 'A Hashly Dragon with the santuario shirt, up to 70 HBAR'],
  ['Let Sharkly judge', 'Find me a Wild Tiger that is worth its price, around 900 HBAR'],
  ['Sell one of yours', 'Sell my Hashly Dragon at a fair price'],
  ['Just ask', 'What are Hashly Dragons really selling for this month?'],
];

// While Sharkly works, the whole shark swims in place. It is an animated image cut where
// its last frame meets the first, with the backdrop cut away frame by frame, so the loop
// has no seam, sits on any background and the chat can redraw freely.
const swimming = () => h('img', { class: 'swimming', src: '/shark-swim.webp', alt: '', width: 56, height: 28 });

const avatar = (thinking) => h('span', { class: thinking ? 'avatar thinking' : 'avatar' },
  thinking ? swimming() : h('img', { src: '/sharkly-icon.png', alt: '', width: 32, height: 32 }));

function message(m, last, index) {
  // With an order on screen, its own card already shows these.
  const shown = last && state.composer.draft ? [] : (m.photos ?? []);
  if (m.role === 'user') {
    return h('div', { class: 'turn user' },
      m.images?.length > 0 && h('div', { class: 'sent-photos' }, m.images.map((p) => h('img', { class: 'sent-photo', src: photoSrc(p), alt: 'Your photo' }))),
      m.text && h('p', { class: 'says' }, m.text));
  }
  return h('div', { class: 'turn assistant' }, avatar(false),
    h('div', { class: 'reply' },
      h('p', { class: 'says' }, m.text),
      shown.length > 0 && h('div', { class: `shown n${shown.length}` }, shown.map((p) =>
        h('figure', {}, spotlight(p.image, p.trait, readable(p.label), 640), h('figcaption', {}, readable(p.label))))),
      m.sale && saleCard(m.sale),
      m.sales?.length > 0 && h('div', { class: 'sale-list' },
        m.sales.map(saleCard),
        m.sales.filter((x) => !x.done && (x.action === 'unlist' || x.priceHbar)).length > 1 &&
          button(m.sales.every((x) => x.action === 'unlist') ? `Take all ${m.sales.length} off sale` : `Sell all ${m.sales.filter((x) => !x.done).length}`, () => sellAllFromChat(m.sales), { kind: 'primary', name: 'sell-all' })),
      m.sends?.length > 0 && sendList(m.sends),
      (m.reasoning?.length > 0 || m.steps?.length > 0) && foldable(`turn-${index}`, 'How it worked this out', understanding(m)),
    ));
}

function saleCard(sale) {
  pictureFor(sale);
  const unlist = sale.action === 'unlist';
  const status = sale.done ? (unlist ? 'No longer for sale' : `For sale on SentX at ${hbar(sale.priceHbar)}`)
    : sale.listed ? `For sale now${sale.floor ? `, floor ${hbar(sale.floor)}` : ''}` : sale.floor ? `Floor ${hbar(sale.floor)}` : 'Not for sale yet';
  const label = unlist ? 'Take it off sale' : sale.listed && !sale.done ? `Change the price to ${hbar(sale.priceHbar)}` : `Sell it for ${hbar(sale.priceHbar)}`;
  return h('div', { class: 'sale-card' },
    picture(state.nftInfo[nftKey(sale)]?.image ?? sale.cover, '', 240),
    h('div', {},
      h('p', {}, `${sale.collection} #${sale.serial}`),
      h('p', { class: 'small' }, `${status} · ${sale.token}`),
      !sale.done && (unlist || sale.priceHbar)
        ? button(label, () => sellFromChat(sale), { kind: 'primary', name: unlist ? 'unsell' : 'sell' })
        : !sale.done && h('p', { class: 'small' }, 'Tell me the price and I will prepare it'),
      !sale.done && h('p', { class: 'small' }, 'The NFT stays in your wallet until someone buys it')));
}

function sendList(cards) {
  const open = cards.filter((c) => !c.done && !c.problem);
  const groups = new Map();
  for (const c of open) groups.set(`${c.how}|${c.at ?? ''}`, (groups.get(`${c.how}|${c.at ?? ''}`) ?? 0) + 1);
  const signatures = [...groups.values()].reduce((sum, n) => sum + Math.ceil(n / 10), 0);
  return h('div', { class: 'sale-list' },
    cards.map(sendCard),
    open.length > 1 && button(`Send all ${open.length}`, () => sendFromChat(cards), { kind: 'primary', name: 'send-all' }),
    open.length > 1 && h('p', { class: 'small' }, signatures > 1 ? `${signatures} signatures in your wallet, up to 10 NFTs each` : 'One signature in your wallet'));
}

function sendCard(card) {
  pictureFor(card);
  const status = card.problem ? card.problemText
    : card.done ? (card.how === 'scheduled' ? `Scheduled on Hedera for ${time(card.at)}` : card.how === 'airdrop' && !card.receiverReady ? 'Airdropped. It waits until they accept it' : 'Sent')
    : card.how === 'scheduled' ? `Hedera sends it by itself on ${time(card.at)}, even with Sharkly closed. It stays in your wallet until then`
    : card.fallbackFee ? 'This collection charges a royalty when an NFT changes hands without a sale, so it goes as an airdrop and you pay it'
    : card.how === 'airdrop' && !card.receiverReady ? `${card.to} has not associated ${card.collection}, so it goes as an airdrop that they accept in their wallet`
    : 'It arrives in their wallet at once';
  const label = card.how === 'scheduled' ? `Schedule for ${date(card.at)}` : card.how === 'airdrop' ? 'Send as airdrop' : 'Send it';
  return h('div', { class: 'sale-card' },
    picture(state.nftInfo[nftKey(card)]?.image ?? card.image, '', 240),
    h('div', {},
      h('p', {}, `${card.collection} #${card.serial} to ${card.to}`),
      h('p', { class: card.problem ? 'small warn-text' : 'small' }, `${status} · ${card.token}`),
      card.listed && !card.done && !card.problem && h('p', { class: 'small' }, 'It is for sale on SentX. Sending it ends that listing'),
      card.done && card.tx && link(explorer('transaction', card.tx), 'See it on HashScan'),
      !card.done && !card.problem && button(label, () => sendFromChat([card]), { kind: 'primary', name: 'send' })));
}

// Collections without a cover show each NFT's own picture, fetched once.
function pictureFor(n) {
  const key = nftKey(n);
  if (key in state.nftInfo) return;
  state.nftInfo[key] = null;
  get(`/nft?token=${n.token}&serial=${n.serial}`)
    .then((info) => { state.nftInfo[key] = info; if (state.view === 'chat') render(); })
    .catch(() => { state.nftInfo[key] = {}; });
}

const thinking = (c) =>
  h('div', { class: 'turn assistant working', role: 'status' }, avatar(true),
    h('div', { class: 'reply' },
      h('p', { class: 'thinking-line' }, c.steps.length ? 'Looking into it' : 'Reading your message',
        h('span', { class: 'dots', 'aria-hidden': 'true' }, h('i'), h('i'), h('i')), h('span', { class: 'small', id: 'thinking-time' })),
      c.steps.length > 0 && lookups(c.steps)));

function modePicker(draft) {
  const c = state.composer;
  // Something in the order needs judging: choosing to buy at once asks Sharkly to rewrite it
  // without that, turning what a program can check (such as the seller) into a condition.
  const pick = (mode) => {
    if (mode === 'direct' && !draft.canBuyDirectly) return send('Buy as soon as one fits, without studying each one');
    c.mode = mode;
    render();
  };
  const option = (mode, title, text) =>
    h('label', { class: 'mode' },
      h('input', { type: 'radio', name: 'mode', value: mode, checked: c.mode === mode, disabled: c.busy, onChange: () => pick(mode) }),
      h('span', {}, h('span', { class: 'mode-title' }, title), h('span', { class: 'small' }, text)));
  return h('fieldset', { class: 'modes' },
    h('legend', {}, 'How to buy'),
    option('direct', 'Buy as soon as one fits', draft.canBuyDirectly
      ? draft.spec.maxPriceHbar === null ? 'The cheapest one that meets this, at whatever it costs then' : `The cheapest one that meets this, up to ${hbar(draft.spec.maxPriceHbar)}, without judging the price`
      : `Sharkly rewrites the order without what needs judging${draft.spec.preferences ? `: "${draft.spec.preferences}"` : ''}`),
    option('study', 'Study each one first', 'It reads real sales and buys only when the price is fair'));
}

function draftPanel(draft) {
  const { spec } = draft;
  const { image, trait } = coverOf(spec);
  const left = state.me.allowance?.usableHbar;
  const need = draft.costHbar;
  const balance = state.me.allowance?.balanceHbar;
  const short = !state.settings.dryRun && left !== undefined && need != null && left < need;
  // Raise the allowance by what is missing, keeping what other orders already count on.
  const raiseTo = short ? Math.ceil((state.me.allowance?.remainingHbar ?? 0) + need - left) : null;
  const poor = short && balance != null && balance < need;
  const associate = draft.needsAssociation && !state.settings.dryRun;
  return h('aside', { class: 'draft', 'aria-label': 'Your order', 'data-keep-scroll': 'draft' },
    spotlight(image, trait, titleOf(spec), 800),
    h('div', { class: 'draft-body' },
      h('div', {}, h('h2', {}, titleOf(spec)), h('p', { class: 'small' }, trait ? 'Any NFT of the collection with the part that is lit' : spec.named?.length ? `From ${spec.collection}` : link(explorer('token', spec.token), spec.token))),
      modePicker(draft),
      facts(spec, { mode: state.composer.mode, sayMode: false }),
    ),
    h('div', { class: 'draft-action' },
      spec.maxPriceHbar === null && h('p', { class: 'small' }, need != null
        ? `No maximum price: it buys the cheapest one when it starts, whatever it costs then. Today that is ${hbar(need)}. Make sure that is what you want`
        : 'No maximum price: it buys the cheapest one when it starts, whatever it costs then. Make sure that is what you want'),
      poor
        ? h('p', { class: 'small warn-text' }, `Your wallet has ${hbar(balance)} and this needs about ${hbar(need)}`)
        : short && h('p', { class: 'small' }, `Your allowance has ${hbar(left)} left. The button raises it to ${hbar(raiseTo)} in your wallet first${state.me.allowance?.endsAt ? '' : ', with two signatures: the allowance and the date it ends'}`),
      associate && h('p', { class: 'small' }, `Your wallet is not associated with ${spec.collection} yet, so the button asks your wallet for it first and the NFT arrives straight away. Without it, it arrives as an airdrop you accept in your wallet`),
      short && !poor
        ? button(`${associate ? 'Associate, approve' : 'Approve'} ${hbar(raiseTo)} and start`, () => approveAndConfirm(raiseTo), { kind: 'primary wide', name: 'confirm' })
        : button(associate ? `Associate ${spec.collection} and start` : state.composer.replaces ? 'Save the changes' : 'Confirm and start', confirmDraft, { kind: 'primary wide', name: 'confirm' }),
      h('p', { class: 'small' }, spec.startsAt ? `It starts ${time(spec.startsAt)} and works until ${date(spec.expiresAt)}, also with this page closed` : `It works until ${date(spec.expiresAt)}, also with this page closed`),
    ),
  );
}

function compose() {
  const c = state.composer;
  const started = c.conversation.length > 0;
  const field = h('textarea', {
    id: 'rule', rows: started ? 1 : 2, maxlength: '1000', 'aria-label': 'Message to Sharkly',
    placeholder: c.draft ? 'Change something, or ask' : started ? 'Write a message' : 'Say what you want to buy, ask anything, or paste a photo',
    onInput: () => (c.text = field.value),
    onKeydown: (e) => { if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) { e.preventDefault(); send(field.value); } },
    onPaste: (e) => { const files = pictureFiles(e.clipboardData); if (files.length) { e.preventDefault(); attach(files); } },
  });
  field.value = c.text ?? '';
  const picker = h('input', { type: 'file', accept: 'image/png,image/jpeg,image/webp', multiple: true, hidden: true, onChange: () => attach([...picker.files]) });
  return h('form', { class: 'compose', onSubmit: (e) => { e.preventDefault(); send(field.value); } },
    c.error && h('p', { class: 'notice error', role: 'alert' }, c.error),
    c.photos.length > 0 && h('div', { class: 'attached' }, c.photos.map((p, i) =>
      h('div', {}, h('img', { src: photoSrc(p), alt: `Photo ${i + 1}` }), iconButton('x', 'Remove photo', () => { c.photos.splice(i, 1); render(); })))),
    h('div', { class: 'compose-line' },
      picker,
      iconButton('image', 'Add a photo', () => picker.click(), { disabled: c.busy }),
      field,
      h('button', { class: 'icon-button send', type: 'submit', 'aria-label': 'Send', title: 'Send', disabled: c.busy }, icon('send')),
    ),
  );
}

const welcome = () => [
  h('div', { class: 'welcome' },
    h('h1', {}, 'Buy, sell or just ask'),
    h('p', { class: 'lead' }, 'Describe an NFT and the most you would pay, ask to sell one from your wallet, or ask about any collection on SentX'),
    compose(),
    h('ul', { class: 'examples' }, EXAMPLES.map(([title, text]) =>
      h('li', {}, h('button', { type: 'button', onClick: () => suggest(text) }, h('span', { class: 'small' }, title), text)))),
  ),
  state.collections.length > 0 && h('section', { class: 'browse' },
    h('h2', {}, 'Most traded this month'),
    h('ul', { class: 'shelf' }, state.collections.slice(0, 18).map((c) =>
      h('li', {}, h('button', { type: 'button', onClick: () => suggest(`One ${c.name.trim()} up to `) },
        picture(c.image, '', 320), h('span', { class: 'shelf-name' }, c.name), h('span', { class: 'small' }, `From ${hbar(c.floor)}`)))))),
];

export function chatView() {
  const c = state.composer;
  const started = c.conversation.length > 0;
  const drop = {
    onDragover: (e) => { e.preventDefault(); e.currentTarget.classList.add('dropping'); },
    onDragleave: (e) => { if (!e.currentTarget.contains(e.relatedTarget)) e.currentTarget.classList.remove('dropping'); },
    onDrop: (e) => { e.preventDefault(); e.currentTarget.classList.remove('dropping'); if (!c.busy) attach(pictureFiles(e.dataTransfer)); },
  };
  if (!started) return h('main', { class: 'chat empty', ...drop }, c.replaces && h('p', { class: 'notice' }, 'Write the order again with your changes. The old one ends when you confirm the new one.'), welcome());
  const draft = c.draft && !c.busy && c.draft;
  return h('main', { class: draft ? 'chat with-draft' : 'chat', ...drop },
    h('section', { class: 'talk-column', 'aria-label': 'Chat with Sharkly' },
      h('div', { class: 'talk', id: 'talk', 'aria-live': 'polite' },
        h('div', { class: 'talk-inner' },
          c.conversation.map((m, i) => message(m, i === c.conversation.length - 1, i)),
          c.busy && thinking(c))),
      h('div', { class: 'compose-dock' },
        c.replaces && c.draft && h('p', { class: 'small change-note' }, 'You are changing an open order. Switch how it buys here, or write what to change. The old one ends when you confirm'),
        compose(),
        h('div', { class: 'compose-foot' }, pulseLine(), !c.busy && button('New chat', () => newChat(), { kind: 'quiet' })))),
    draft && draftPanel(draft),
  );
}
