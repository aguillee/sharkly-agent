import { answerChoice, approveAndConfirm, attach, confirmDraft, newChat, nftKey, sellAllFromChat, sellFromChat, send, sendFromChat, suggest } from './actions.js';
import { get } from './api.js';
import { date, readable, time } from './format.js';
import { photoSrc, pictureFiles } from './photos.js';
import { totals } from './totals.js';
import { render, state } from './store.js';
import { button, coverOf, explorer, facts, foldable, h, hbar, icon, iconButton, link, lookups, picture, pulseLine, spotlight, thinkingDots, titleOf, took, understanding } from './ui.js';

const EXAMPLES = [
  ['Buy it as soon as it fits', 'A Hashly Dragon with the santuario shirt, up to 70 HBAR'],
  ['Study each one first', 'Find me a Wild Tiger that is worth its price, around 900 HBAR'],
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
      m.sale && saleBatch([m.sale], index),
      m.sales?.length > 0 && saleBatch(m.sales, index),
      m.sends?.length > 0 && sendBatch(m.sends, index),
      last && m.choices?.length > 1 && !state.composer.busy && !m.answered && questionCard(m),
      (m.reasoning?.length > 0 || m.steps?.length > 0) && foldable(`turn-${index}`, thoughtTitle(m), understanding(m)),
    ));
}

// Several NFTs in one message are one card: who, what and how in two lines, the pictures
// stacked, one main button for all of them, and each one behind "See each one".

const imageOf = (n) => { pictureFor(n); return state.nftInfo[nftKey(n)]?.image ?? n.image ?? n.cover; };
const one = (list, pick) => { const values = [...new Set(list.map(pick))]; return values.length === 1 ? values[0] : null; };
const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;
const countText = (parts) => parts.filter(([n]) => n > 0).map(([n, text]) => `${n} ${text}`).join(', ');

function stack(items) {
  const shown = items.slice(0, 5);
  return h('div', { class: 'batch-stack', 'aria-hidden': 'true' },
    shown.map((n) => picture(imageOf(n), '', 120)),
    items.length > shown.length && h('span', { class: 'batch-more' }, `+${items.length - shown.length}`));
}

function batch({ items, index, kind, title, lines, action, done, rows }) {
  return h('div', { class: `batch${done ? ' done' : ''}` },
    h('div', { class: 'batch-head' },
      stack(items),
      h('div', { class: 'batch-text' },
        h('p', { class: 'batch-title' }, title),
        lines.filter(Boolean).map((line) => (typeof line === 'string' ? h('p', { class: 'small' }, line) : line)))),
    action && h('div', { class: 'batch-action' }, action),
    items.length > 1 && foldable(`${kind}-${index}`, `See each one (${items.length})`, h('ul', { class: 'batch-rows' }, rows)));
}

function row(n, status, act, warn = false) {
  return h('li', {},
    picture(imageOf(n), '', 80),
    h('span', { class: 'batch-row-text' }, h('span', {}, `${n.collection} #${n.serial}`), h('span', { class: warn ? 'small warn-text' : 'small' }, status)),
    act);
}

function saleBatch(sales, index) {
  const unlist = sales.every((x) => x.action === 'unlist');
  const open = sales.filter((x) => !x.done && (x.action === 'unlist' || x.priceHbar));
  const name = one(sales, (x) => x.collection) ?? 'NFTs';
  const price = one(sales.filter((x) => x.action !== 'unlist'), (x) => x.priceHbar);
  const relist = open.filter((x) => x.action !== 'unlist' && x.listed).length;
  const missing = sales.filter((x) => !x.done && x.action !== 'unlist' && !x.priceHbar).length;
  const single = sales.length === 1 ? sales[0] : null;
  const what = single ? `${single.collection} #${single.serial}` : `${sales.length} ${name}`;
  const done = !open.length && !missing;
  const title = done
    ? unlist ? `${what} no longer for sale` : `${what} for sale on SentX${price ? ` at ${hbar(price)}` : ''}`
    : unlist ? `Take ${what} off sale` : `Sell ${what}${price ? ` at ${hbar(price)} each`.replace(single ? ' each' : '', '') : ''}`;
  const status = (x) => x.done ? (x.action === 'unlist' ? 'No longer for sale' : `For sale at ${hbar(x.priceHbar)}`)
    : x.action === 'unlist' ? 'Comes off sale' : !x.priceHbar ? 'Tell me the price' : x.listed ? `Now ${hbar(x.listedPrice ?? x.priceHbar)}, goes to ${hbar(x.priceHbar)}` : `${hbar(x.priceHbar)}${x.floor ? ` · floor ${hbar(x.floor)}` : ''}`;
  return batch({
    items: sales, index, kind: 'sale', done, title,
    lines: [
      !done && !unlist && 'They stay in your wallet until someone buys them'.replace('They stay', single ? 'It stays' : 'They stay').replace('buys them', single ? 'buys it' : 'buys them'),
      !done && relist > 0 && `${plural(relist, 'is')} already for sale and gets the new price`.replace(/^(\d+) iss?/, (_, n) => `${n} ${n === '1' ? 'is' : 'are'}`),
      missing > 0 && `${missing} without a price yet: tell me one`,
      !done && open.length > 1 && 'One signature for the collection, or none if SentX can already list it',
    ],
    action: open.length > 0 && button(
      unlist ? (open.length > 1 ? `Take all ${open.length} off sale` : 'Take it off sale') : open.length > 1 ? `Sell all ${open.length}` : `Sell it for ${hbar(open[0].priceHbar)}`,
      () => (open.length > 1 ? sellAllFromChat(sales) : sellFromChat(open[0])), { kind: 'primary', name: open.length > 1 ? 'sell-all' : 'sell' }),
    rows: sales.map((x) => row(x, status(x), !x.done && open.length > 1 && open.includes(x) && h('button', { type: 'button', class: 'row-action', onClick: () => sellFromChat(x) }, 'Just this one'))),
  });
}

function sendBatch(cards, index) {
  const open = cards.filter((c) => !c.done && !c.problem);
  const sent = cards.filter((c) => c.done);
  const problems = cards.filter((c) => c.problem);
  const groups = new Map();
  for (const c of open) groups.set(`${c.how}|${c.at ?? ''}|${c.memo ?? ''}`, (groups.get(`${c.how}|${c.at ?? ''}|${c.memo ?? ''}`) ?? 0) + 1);
  const signatures = [...groups.values()].reduce((sum, n) => sum + Math.ceil(n / 10), 0);
  const memo = one(open, (c) => c.memo);
  const name = one(cards, (c) => c.collection) ?? 'NFTs';
  const to = one(cards, (c) => c.to);
  const single = cards.length === 1 ? cards[0] : null;
  const what = single ? `${single.collection} #${single.serial}` : `${cards.length} ${name}`;
  const at = one(open, (c) => c.at);
  const now = open.filter((c) => c.how === 'transfer').length;
  const air = open.filter((c) => c.how === 'airdrop');
  const later = open.filter((c) => c.how === 'scheduled').length;
  const listed = open.filter((c) => c.listed).length;
  const done = !open.length;
  const how = (c) => c.problem ? c.problemText
    : c.done ? (c.how === 'scheduled' ? `Scheduled for ${time(c.at)}` : c.how === 'airdrop' && !c.receiverReady ? 'Airdropped, waiting for them to accept' : 'Sent')
    : c.how === 'scheduled' ? `On ${time(c.at)}` : c.fallbackFee ? 'Airdrop: you pay its royalty' : c.how === 'airdrop' && !c.receiverReady ? 'Airdrop they accept' : c.how === 'airdrop' ? 'Airdrop, arrives at once' : 'Arrives at once';
  const reason = air.some((c) => !c.receiverReady) ? `${to ?? 'The receiver'} has not associated ${name === 'NFTs' ? 'the collection' : name}, so they accept the airdrop in their wallet`
    : air.some((c) => c.fallbackFee) ? 'The collection charges a royalty when an NFT changes hands without a sale, so it goes as an airdrop and you pay it' : null;
  const label = !open.length ? null
    : open.length > 1 ? `Send all ${open.length}`
    : open[0].how === 'scheduled' ? `Schedule for ${date(open[0].at)}` : open[0].how === 'airdrop' ? 'Send as airdrop' : 'Send it';
  const firstTx = sent.find((c) => c.tx)?.tx;
  return batch({
    items: cards, index, kind: 'send', done,
    title: done ? `${what} sent${to ? ` to ${to}` : ''}` : `Send ${what}${to ? ` to ${to}` : ''}${later && at ? ` on ${time(at)}` : ''}`,
    lines: done
      ? [countText([[sent.filter((c) => c.how === 'transfer' || (c.how === 'airdrop' && c.receiverReady)).length, 'arrived'], [sent.filter((c) => c.how === 'airdrop' && !c.receiverReady).length, 'waiting for them to accept'], [sent.filter((c) => c.how === 'scheduled').length, 'scheduled on Hedera']]),
        sentProof(sent)]
      : [
        countText([[now, now === 1 && !air.length && !later ? 'arrives at once' : 'arrive at once'], [air.length, 'as an airdrop'], [later, 'scheduled on Hedera']]).replace(/^1 arrive at once$/, 'It arrives at once') + ` · ${signatures > 1 ? `${signatures} signatures${[...groups.values()].some((n) => n > 10) ? ', 10 NFTs at most in each' : ''}` : 'one signature'}`,
        memo && `Memo: “${memo}”`,
        reason,
        later > 0 && 'Hedera sends it by itself on that date, even with Sharkly closed',
        listed > 0 && `${plural(listed, 'is')} for sale on SentX; sending ends that listing`.replace(/^(\d+) iss?/, (_, n) => `${n} ${n === '1' ? 'is' : 'are'}`),
        problems.length > 0 && h('p', { class: 'small warn-text' }, single ? single.problemText : `${problems.length} cannot go: ${problems[0].problemText}`),
      ],
    action: label && button(label, () => sendFromChat(open.length > 1 ? cards : [open[0]]), { kind: 'primary', name: open.length > 1 ? 'send-all' : 'send' }),
    rows: cards.map((c) => row(c, how(c), !c.done && !c.problem && open.length > 1 && h('button', { type: 'button', class: 'row-action', onClick: () => sendFromChat([c]) }, 'Just this one'), Boolean(c.problem))),
  });
}

/**
 * Once Hedera confirms a send: a clear tick, each transaction on HashScan and the record
 * where Sharkly wrote it down.
 */
function sentProof(sent) {
  const txs = [...new Set(sent.map((c) => c.tx).filter(Boolean))];
  const scheduled = sent.every((c) => c.how === 'scheduled');
  const topic = state.me?.topicId && state.me.topicId !== 'dry-run' ? state.me.topicId : null;
  return h('div', { class: 'sent-ok' },
    h('p', { class: 'sent-ok-title' }, icon('check', 16), scheduled ? 'Hedera confirmed the schedule' : 'Hedera confirmed the send'),
    h('p', { class: 'sent-ok-links small' },
      txs.map((tx, i) => link(explorer('transaction', tx), txs.length > 1 ? `Transaction ${i + 1} on HashScan` : 'See it on HashScan')),
      topic && link(explorer('topic', topic), 'See it in your record')));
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

/** "Thought for 14s · 4 lookups", so the fold says what is inside before opening it. */
function thoughtTitle(m) {
  const parts = [m.thoughtMs ? `Thought for ${took(m.thoughtMs)}` : 'How it worked this out'];
  if (m.steps?.length) parts.push(`${m.steps.length} lookup${m.steps.length === 1 ? '' : 's'}`);
  return parts.join(' · ');
}

/**
 * While Sharkly works: one line that says it is thinking, with its clock, and each lookup
 * below it as it finishes, with its time.
 */
const thinking = (c) =>
  h('div', { class: 'turn assistant working', role: 'status' }, avatar(true),
    h('div', { class: 'reply' },
      h('div', { class: 'run-card' },
        h('div', { class: 'run-head' }, thinkingDots(), h('span', { class: 'shimmer' }, c.paying ? `Sign ${hbar(state.settings.chatFeeHbar)} in your wallet to start this chat` : 'Thinking'),
          h('span', { class: 'run-time', id: 'thinking-time' }, took(Date.now() - c.since))),
        c.steps.length > 0 && lookups(c.steps))));

/**
 * When Sharkly needs one answer: the likely answers as lettered rows, the one it thinks is
 * right marked, a line for anything else, and Continue. A, B, C and Enter work too.
 */
function questionCard(m) {
  const q = state.question ??= { pick: m.suggested ?? null, other: '' };
  const letters = 'ABCD';
  const sendIt = () => {
    const text = q.other.trim() || (q.pick != null ? m.choices[q.pick] : '');
    if (!text) return;
    state.question = null;
    answerChoice(m, text);
  };
  const other = h('input', { class: 'choice-other', placeholder: 'Something else…', value: q.other, 'aria-label': 'Something else',
    onInput: (e) => { q.other = e.target.value; if (q.other) { q.pick = null; for (const r of document.querySelectorAll('.choice')) r.classList.remove('picked'); } },
    onKeydown: (e) => { if (e.key === 'Enter') { e.preventDefault(); sendIt(); } } });
  return h('div', { class: 'question-card', role: 'group', 'aria-label': 'Answer Sharkly', tabIndex: -1,
    onKeydown: (e) => {
      if (e.target.tagName === 'INPUT') return;
      const n = letters.indexOf(e.key.toUpperCase());
      if (n >= 0 && n < m.choices.length) { q.pick = n; q.other = ''; render(); }
      if (e.key === 'Enter') sendIt();
    } },
    h('div', { class: 'question-head' }, icon('chat', 15), 'Pick an answer'),
    h('div', { class: 'choices' },
      m.choices.map((text, i) => h('button', { type: 'button', class: `choice${q.pick === i ? ' picked' : ''}`, onClick: () => { q.pick = i; q.other = ''; render(); }, onDblclick: () => { q.pick = i; sendIt(); } },
        h('kbd', {}, letters[i]), h('span', {}, text), m.suggested === i && h('span', { class: 'small choice-hint' }, 'Sharkly thinks this'))),
      h('label', { class: 'choice other' }, h('kbd', {}, letters[m.choices.length]), other)),
    h('div', { class: 'question-foot' },
      h('button', { type: 'button', class: 'choice-skip', onClick: () => { m.answered = true; state.question = null; render(); } }, 'Skip'),
      h('button', { type: 'button', class: 'choice-go', disabled: q.pick == null && !q.other.trim(), onClick: sendIt }, 'Continue', h('kbd', {}, '↵'))));
}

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
      ? draft.spec.maxPriceHbar === null ? `The cheapest one that meets this${draft.capHbar ? `, up to ${hbar(draft.capHbar)}` : ''}` : `The cheapest one that meets this, up to ${hbar(draft.spec.maxPriceHbar)}, without judging the price`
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
      h('div', {}, h('h2', {}, titleOf(spec)), h('p', { class: 'small' }, trait ? `Any ${spec.collection} with the trait in the picture` : spec.named?.length ? `From ${spec.collection}` : link(explorer('token', spec.token), spec.token))),
      modePicker(draft),
      facts(spec, { mode: state.composer.mode, sayMode: false }),
    ),
    h('div', { class: 'draft-action' },
      spec.maxPriceHbar === null && h('p', { class: draft.capHbar ? 'small' : 'small warn-text' }, draft.capHbar
        ? `No maximum given, so it pays at today's prices: up to ${hbar(draft.capHbar)}, the cheapest that fits now plus 25%, and never a sudden expensive listing`
        : 'Nothing that fits is for sale now. Tell Sharkly the most you would pay, so it knows when to buy'),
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

const fee = () => state.settings.chatFeeHbar ?? 0;

/** A chat where something went through: it stays to read, and the next thing starts anew. */
const closedBar = () => h('div', { class: 'compose closed' },
  h('p', {}, icon('check', 16), 'Done. This chat is closed'),
  button(fee() && !state.settings.dryRun ? `New chat · ${hbar(fee())}` : 'New chat', () => newChat(), { kind: 'primary', name: 'new-chat' }));

/** Under an empty chat: what starting it costs, and what that HBAR is for. */
const feeNote = () => fee() > 0 && h('p', { class: 'small fee-note' }, state.settings.dryRun
  ? `In real mode each new chat costs ${hbar(fee())}, paid to the agent only to cover its running costs. This simulation charges nothing`
  : `This chat costs ${hbar(fee())}, a plain payment you sign once in your wallet. It goes to the agent only to cover its running costs, the AI and the Hedera fees, and never touches your spending limit`);

function compose() {
  const c = state.composer;
  if (c.closed) return closedBar();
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
    feeNote(),
    totals(state.totals, { compact: true }),
    h('ul', { class: 'examples' }, EXAMPLES.map(([title, text]) =>
      h('li', {}, h('button', { type: 'button', onClick: () => send(text) }, h('span', { class: 'small' }, title), text)))),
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
        h('div', { class: 'compose-foot' }, pulseLine(), !c.busy && !c.closed && button(fee() && !state.settings.dryRun ? `New chat · ${hbar(fee())}` : 'New chat', () => newChat(), { kind: 'quiet' })))),
    draft && draftPanel(draft),
  );
}
