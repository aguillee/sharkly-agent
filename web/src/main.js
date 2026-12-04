import { get, post } from './api.js';
import { h, link } from './dom.js';
import { ago, date, decisionChecks, decisionText, discardChecks, discardText, eventText, hbar, nftName, plain, PURCHASE, readable, readingText, scanText, time, TOOLS, WAITING } from './format.js';
import { icon } from './icons.js';
import { landing } from './landing.js';
import { photoSrc, pictureFiles, readPhoto } from './photos.js';
import { picture } from './picture.js';

const MAX_PHOTOS = 4;

const root = document.getElementById('app');
const state = {
  settings: null,
  me: null,
  orders: [],
  selected: null, // order id
  detail: null, // { order, studies, events }
  composer: null, // see emptyComposer
  collections: [],
  study: null, // id of the study open on top of the page
  tab: 'chat', // what a phone shows: chat or orders
  editLimit: false,
  notice: null,
  busy: null,
};
const emptyComposer = (replaces = null, text = '') => ({
  conversation: [], // { role, text, images?, photos? }
  draft: null,
  replaces,
  text,
  photos: [], // attached, not sent yet
  steps: [], // what Sharkly is looking up
  busy: false,
  error: null,
});

const explorer = (kind, id) => `https://hashscan.io/${state.settings.network}/${kind}/${encodeURIComponent(id)}`;
const wallet = () => import('./wallet.js');
const walletSettings = () => ({
  projectId: state.settings.walletConnectProjectId,
  network: state.settings.network,
  agentAccountId: state.settings.agentAccountId,
});

// ── Actions ──────────────────────────────────────────────────────

/** Runs an action, blocks its button meanwhile and shows any error. */
async function act(name, fn) {
  if (state.busy) return;
  state.busy = name;
  state.notice = null;
  render();
  try {
    await fn();
  } catch (err) {
    if (err.status === 401) return signOut();
    state.notice = { kind: 'error', text: walletError(err) };
  } finally {
    state.busy = null;
    render();
  }
}

function walletError(err) {
  let text = err?.message ?? String(err);
  // The wallet library packs the real reason inside a block of JSON.
  try {
    text = JSON.parse(text.slice(text.indexOf('{'))).txError.message ?? text;
  } catch {}
  return /reject|declin|USER_REJECT|closed/i.test(text) ? 'You cancelled it in the wallet. Nothing changed.' : text;
}

const signIn = () =>
  act('connect', async () => {
    const { connectAccount, signMessage } = await wallet();
    const accountId = await connectAccount(walletSettings());
    const { nonce, message } = await post('/auth/challenge', { accountId });
    const signatureMap = await signMessage(walletSettings(), accountId, message);
    await post('/auth/login', { nonce, signatureMap });
    await loadPanel();
  });

async function signOut() {
  await post('/auth/logout').catch(() => {});
  (await wallet().catch(() => null))?.disconnect();
  location.reload();
}

const setAllowance = (amount) =>
  act('allowance', async () => {
    const { approveAllowance } = await wallet();
    await approveAllowance(walletSettings(), state.me.accountId, amount);
    // The mirror node takes a few seconds to show it.
    for (let i = 0; i < 10; i++) {
      await new Promise((resolve) => setTimeout(resolve, 1500));
      await refreshMe();
      if (state.me.allowance?.remainingHbar === amount) break;
    }
    await post('/allowance/changed');
    state.editLimit = false;
    state.notice = { kind: 'ok', text: amount ? `Sharkly can now spend up to ${hbar(amount)}.` : 'Permission revoked. Sharkly cannot spend anything.' };
  });

const stopEverything = () =>
  act('stop', async () => {
    await post('/stop');
    await refreshMe();
    state.notice = {
      kind: 'ok',
      text: state.me.allowance?.remainingHbar
        ? 'Sharkly stopped. To also remove its permission on Hedera, press Revoke.'
        : 'Sharkly stopped.',
    };
  });

async function attach(files) {
  const c = state.composer;
  const used = c.conversation.flatMap((m) => m.images ?? []).length;
  c.error = null;
  try {
    for (const file of files) {
      if (used + c.photos.length >= MAX_PHOTOS) throw new Error(`A conversation can have ${MAX_PHOTOS} photos. Start over to use others.`);
      c.photos.push(await readPhoto(file));
    }
  } catch (err) {
    c.error = err.message;
  }
  render();
  document.getElementById('rule')?.focus();
}

async function sendRule(text) {
  const c = state.composer;
  const images = c.photos;
  if ((!text.trim() && !images.length) || c.busy) return;
  Object.assign(c, { busy: true, error: null, text: '', photos: [], steps: [] });
  c.conversation.push({ role: 'user', text: text.trim(), ...(images.length ? { images } : {}) });
  render();
  try {
    const result = await post('/orders/interpret', { conversation: c.conversation.map(({ photos, steps, reasoning, ...m }) => m) });
    c.conversation.push({ role: 'assistant', text: result.message, photos: result.photos ?? [], steps: result.steps ?? [], reasoning: result.reasoning ?? [] });
    c.draft = result.status === 'ready' ? result.order : null;
  } catch (err) {
    c.conversation.pop();
    Object.assign(c, { error: err.message, text, photos: images });
  } finally {
    c.busy = false;
    render();
    document.getElementById('rule')?.focus({ preventScroll: true });
  }
}

const confirmDraft = () =>
  act('confirm', async () => {
    const { draft, replaces } = state.composer;
    const { order } = await post(`/orders/${draft.id}/confirm`, replaces ? { replaces } : {});
    state.composer = emptyComposer();
    state.tab = 'orders';
    await refreshOrders();
    await select(order.id);
  });

const orderAction = (order, action) =>
  act(action, async () => {
    await post(`/orders/${order.id}/${action}`);
    await Promise.all([refreshOrders(), select(order.id)]);
  });

const checkHistory = () =>
  act('verify', async () => {
    const r = await get('/audit/verify');
    state.notice = !r.available
      ? { kind: 'ok', text: 'There is nothing on Hedera to compare yet.' }
      : r.found === r.published && r.chainIntact
        ? { kind: 'ok', text: `All ${r.published} entries of your history are on Hedera, in order and unaltered.` }
        : { kind: 'error', text: `Found ${r.found} of ${r.published} entries on Hedera${r.chainIntact ? '' : ', and the sequence has a gap'}. The latest ones can take a few seconds.` };
  });

// ── Data ─────────────────────────────────────────────────────────

const refreshMe = async () => (state.me = await get('/me'));
const refreshOrders = async () => (state.orders = (await get('/orders')).orders);

async function select(id) {
  state.selected = id;
  state.detail = id ? await get(`/orders/${id}`) : null;
  render();
}

async function loadPanel() {
  await Promise.all([refreshMe(), refreshOrders()]);
  state.composer ??= emptyComposer();
  await select((state.orders.find((o) => o.status === 'active') ?? state.orders[0])?.id ?? null);
  openLive();
}

let live;
let refreshTimer;
function openLive() {
  live?.close();
  live = new EventSource('/api/live');
  const refreshSoon = () => {
    clearTimeout(refreshTimer);
    refreshTimer = setTimeout(async () => {
      await Promise.all([refreshMe(), refreshOrders()]).catch(() => {});
      if (state.selected) state.detail = await get(`/orders/${state.selected}`).catch(() => state.detail);
      render();
    }, 400);
  };
  for (const name of ['live', 'event', 'published']) live.addEventListener(name, refreshSoon);
  live.addEventListener('checked', (e) => {
    state.checkedAt = JSON.parse(e.data).at;
    showChecked();
  });
  live.addEventListener('reading', (e) => {
    const c = state.composer;
    if (!c?.busy) return;
    c.steps.push(JSON.parse(e.data));
    render();
  });
}

/** The only part of the page that changes every second. */
function showChecked() {
  const el = document.getElementById('checked');
  if (!el || !state.checkedAt) return;
  const seconds = Math.max(0, Math.round((Date.now() - state.checkedAt) / 1000));
  el.textContent = seconds < 120 ? `Checked SentX ${seconds} s ago` : 'Reconnecting with SentX';
}
setInterval(showChecked, 1000);

// ── Views ────────────────────────────────────────────────────────

const button = (text, onClick, { kind = '', name, iconName, ...props } = {}) =>
  h('button', { class: `button ${kind}`, type: 'button', onClick, disabled: Boolean(state.busy), ...props },
    iconName && icon(iconName, 16), state.busy && state.busy === name ? 'One moment…' : text);

const iconButton = (name, label, onClick, props = {}) =>
  h('button', { class: 'icon-button', type: 'button', 'aria-label': label, title: label, onClick, ...props }, icon(name));

const notice = () => state.notice && h('p', { class: `notice ${state.notice.kind}`, role: 'status' }, state.notice.text);

function topBar() {
  const { me } = state;
  return h('header', { class: 'top' },
    h('span', { class: 'brand' }, h('img', { src: '/shark.png', alt: '', width: 32, height: 32 }), 'Sharkly', state.settings.dryRun && h('span', { class: 'tag' }, 'Simulation')),
    h('div', { class: 'top-actions' },
      me.stopped
        ? button('Start again', () => act('start', async () => { await post('/start'); await refreshMe(); }), { name: 'start', iconName: 'play' })
        : button(h('span', {}, 'Stop', h('span', { class: 'wide-only' }, ' everything')), stopEverything, { kind: 'danger', name: 'stop', iconName: 'stop' }),
      link(explorer('account', me.accountId), me.accountId, { class: 'account quiet-link' }),
      button('Sign out', signOut, { kind: 'quiet sign-out' }),
    ),
  );
}

// ── Chat ─────────────────────────────────────────────────────────

/** The figures of a lookup in one line. */
const sawLine = (saw) => saw?.length > 0 && h('p', { class: 'small' }, saw.map(([k, v]) => `${k}: ${readable(v)}`).join(' · '));
/** The same figures as a small table. */
const sawTable = (saw) => saw?.length > 0 && h('dl', { class: 'saw' }, saw.map(([k, v]) => h('div', {}, h('dt', {}, k), h('dd', {}, readable(v)))));
const numbered = (items) => h('ol', { class: 'reasoning' }, items.map((x) => h('li', {}, x)));
const checkList = (rows) => h('ul', { class: 'checks' }, rows.map(([ok, name, text]) =>
  h('li', { class: ok ? 'ok' : 'no' }, icon(ok ? 'check' : 'x', 16), h('div', {}, h('h4', {}, name), h('p', { class: 'small' }, text)))));

function understanding({ reasoning = [], steps = [] }) {
  return [
    reasoning.length > 0 && numbered(reasoning),
    steps.length > 0 && h('ul', { class: 'reading done' }, steps.map((x) => h('li', {}, icon('check', 16), h('div', {}, readingText(x), sawLine(x.saw))))),
  ];
}
const foldable = (id, title, content) =>
  h('details', { 'data-fold': id, open: folds.has(id), onToggle: (e) => folds[e.target.open ? 'add' : 'delete'](id) }, h('summary', {}, title), content);
const folds = new Set();

const traitText = (t) => readable(`${t.type}: ${t.values.join(' or ')}`);

function facts(spec) {
  const fact = (term, value, full) => h('div', { class: full && 'full' }, h('dt', {}, term), h('dd', {}, value));
  return h('dl', { class: 'facts' },
    fact('Up to', hbar(spec.maxPriceHbar)),
    fact('How many', String(spec.quantity)),
    fact('When to buy', spec.minDiscountPercent ? `${plain(spec.minDiscountPercent)} % below its value` : 'At a fair price'),
    fact('Until', date(spec.expiresAt)),
    spec.maxRarityRank && fact('Rarity', `Rank ${plain(spec.maxRarityRank)} or rarer`),
    spec.traits.length > 0 && fact(spec.traits.length > 1 ? 'Traits' : 'Trait', spec.traits.map(traitText).join(', '), true),
    spec.preferences && fact('Also', spec.preferences, true),
  );
}

const coverOf = (spec) => spec.traits.find((t) => t.image)?.image ?? spec.image;

function draftCard(draft) {
  const { spec } = draft;
  return h('article', { class: 'draft' },
    h('div', { class: 'draft-cover' }, picture(coverOf(spec), '', 800),
      h('div', { class: 'draft-title' }, h('h3', {}, spec.collection), link(explorer('token', spec.token), spec.token))),
    facts(spec),
    h('div', { class: 'draft-action' },
      button('Confirm and start', confirmDraft, { kind: 'primary wide', name: 'confirm' }),
      h('p', { class: 'small' }, 'Sharkly will buy on its own when it finds a match, without asking again'),
    ),
  );
}

function message(m, last, index) {
  const pictures = [...(m.images ?? []).map((p) => h('img', { class: 'sent-photo', src: photoSrc(p), alt: 'Your photo' }))];
  // With an order on screen, its own card already shows these.
  const shown = last && state.composer.draft ? [] : (m.photos ?? []);
  return h('div', { class: `turn ${m.role}` },
    pictures.length > 0 && h('div', { class: 'sent-photos' }, pictures),
    m.text && h('p', { class: `says ${m.role}` }, m.text),
    (m.reasoning?.length > 0 || m.steps?.length > 0) && foldable(`turn-${index}`, 'How it worked this out', understanding(m)),
    shown.length > 0 && h('div', { class: 'shown' }, shown.map((p) => h('figure', {}, picture(p.image, readable(p.label), 500), h('figcaption', {}, readable(p.label))))),
  );
}

const suggest = (c) => {
  state.composer.text = `One ${c.name.trim()} up to `;
  render();
  const field = document.getElementById('rule');
  field.focus();
  field.setSelectionRange(field.value.length, field.value.length);
};

function chat() {
  const c = state.composer;
  const started = c.conversation.length > 0;
  const field = h('textarea', {
    id: 'rule', rows: 2, maxlength: '1000', disabled: c.busy, 'aria-label': started ? 'Your answer' : 'What do you want to buy?',
    placeholder: started ? (c.draft ? 'Change something' : 'Write your answer') : 'Write what you want, or paste a photo',
    onInput: () => (c.text = field.value),
    onKeydown: (e) => { if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) { e.preventDefault(); sendRule(field.value); } },
    onPaste: (e) => { const files = pictureFiles(e.clipboardData); if (files.length) { e.preventDefault(); attach(files); } },
  });
  field.value = c.text ?? '';
  const picker = h('input', { type: 'file', accept: 'image/png,image/jpeg,image/webp', multiple: true, hidden: true, onChange: () => attach([...picker.files]) });

  return h('section', {
    class: 'chat', 'aria-label': 'Chat with Sharkly',
    onDragover: (e) => { e.preventDefault(); e.currentTarget.classList.add('dropping'); },
    onDragleave: (e) => { if (!e.currentTarget.contains(e.relatedTarget)) e.currentTarget.classList.remove('dropping'); },
    onDrop: (e) => { e.preventDefault(); e.currentTarget.classList.remove('dropping'); if (!c.busy) attach(pictureFiles(e.dataTransfer)); },
  },
    h('div', { class: 'chat-head' },
      h('h2', {}, c.replaces ? 'Change the rule' : 'New order'),
      (started || c.replaces) && !c.busy && button('Start over', () => { state.composer = emptyComposer(); render(); }, { kind: 'quiet' }),
    ),
    h('div', { class: 'talk', id: 'talk', 'aria-live': 'polite' },
      !started && h('div', { class: 'welcome' },
        h('img', { src: '/shark.png', alt: '', width: 72, height: 72 }),
        h('p', { class: 'welcome-title' }, 'What are we hunting?'),
        h('p', { class: 'small' }, 'Name a collection, describe a trait or send a photo of one you like. Add the most you would pay.'),
        state.collections.length > 0 && h('div', { class: 'ideas' }, state.collections.slice(0, 6).map((x) =>
          h('button', { type: 'button', class: 'idea', onClick: () => suggest(x) }, picture(x.image, '', 200), h('span', {}, x.name), h('span', { class: 'small' }, `From ${hbar(x.floor)}`)))),
      ),
      c.conversation.map((m, i) => message(m, i === c.conversation.length - 1, i)),
      c.busy && h('div', { class: 'turn assistant' },
        h('ul', { class: 'reading' }, [...c.steps.map((x) => h('li', {}, icon('check', 16), h('div', {}, readingText(x), sawLine(x.saw)))),
          h('li', { class: 'now' }, icon('search', 16), c.steps.length ? 'Thinking' : 'Reading your message')])),
      c.draft && !c.busy && draftCard(c.draft),
    ),
    h('form', { class: 'compose', onSubmit: (e) => { e.preventDefault(); sendRule(field.value); } },
      c.error && h('p', { class: 'notice error', role: 'alert' }, c.error),
      c.photos.length > 0 && h('div', { class: 'attached' }, c.photos.map((p, i) =>
        h('div', {}, h('img', { src: photoSrc(p), alt: `Photo ${i + 1}` }), iconButton('x', 'Remove photo', () => { c.photos.splice(i, 1); render(); })))),
      field,
      h('div', { class: 'compose-actions' },
        picker,
        iconButton('image', 'Add a photo', () => picker.click(), { disabled: c.busy }),
        h('button', { class: 'icon-button send', type: 'submit', 'aria-label': 'Send', title: 'Send', disabled: c.busy }, icon('send')),
      ),
    ),
  );
}

// ── Spending limit and history ───────────────────────────────────

function limitCard() {
  // A real permission has no place in a simulation, so do not offer to sign one.
  if (state.settings.dryRun) {
    return h('section', { class: 'card' }, h('h2', {}, 'Left to spend'), h('p', { class: 'figure' }, '0 HBAR'), h('p', { class: 'small' }, 'This is a simulation on the live market, and no money moves'));
  }
  const { allowance } = state.me;
  const remaining = allowance?.remainingHbar ?? 0;
  const editing = state.editLimit || (allowance && remaining === 0);
  const input = h('input', { id: 'amount', type: 'number', min: '1', step: '1', 'aria-label': 'New limit in HBAR', value: String(remaining > 0 && remaining < 1e6 ? Math.ceil(remaining) : state.settings.limits.perPurchaseHbar), inputMode: 'numeric' });
  const submit = (e) => {
    e.preventDefault();
    const amount = Number(input.value);
    if (amount > 0 && Number.isFinite(amount)) setAllowance(amount);
  };
  return h('section', { class: 'card' },
    h('h2', {}, 'Left to spend'),
    h('p', { class: 'figure' }, !allowance ? 'Not available' : remaining > 1e9 ? 'No limit' : hbar(remaining)),
    h('p', { class: 'small' }, !allowance
      ? 'Hedera is not answering right now. Your limit has not changed.'
      : remaining === 0
        ? 'Choose the most Sharkly may spend in total'
        : allowance.usableHbar < remaining ? `Your balance covers ${hbar(allowance.usableHbar)} of it` : 'Goes down with each purchase'),
    editing
      ? h('form', { class: 'inline', onSubmit: submit }, input,
          button('Sign in wallet', null, { type: 'submit', kind: 'primary', name: 'allowance' }),
          remaining > 0 && button('Close', () => { state.editLimit = false; render(); }, { kind: 'quiet' }))
      : allowance && h('div', { class: 'row' },
          button('Change', () => { state.editLimit = true; render(); document.getElementById('amount')?.select(); }),
          button('Revoke', () => setAllowance(0), { kind: 'quiet', name: 'allowance' })),
  );
}

function historyCard() {
  const { me } = state;
  const published = me.topicId && me.topicId !== 'dry-run';
  return h('section', { class: 'card' },
    h('h2', {}, 'Your record on Hedera'),
    h('p', { class: 'figure' }, published ? link(explorer('topic', me.topicId), me.topicId) : 'No record yet'),
    h('p', { class: 'small' }, published ? 'Every step and every reason, encrypted' : state.settings.dryRun ? 'A simulation writes nothing on Hedera' : 'Created with your first order'),
    published && h('div', { class: 'row' },
      button('Check it', checkHistory, { name: 'verify' }),
      h('a', { class: 'button quiet', href: '/api/audit/key', download: '', title: 'Opens this history without Sharkly. It cannot move funds and has nothing to do with your wallet. Keep it to yourself.' }, 'Save my reading key'),
    ),
  );
}

function visitCard() {
  const { lastVisit: v } = state.me;
  const total = (key) => state.orders.reduce((n, o) => n + o[key], 0);
  const recent = [v.studied && `${v.studied} studied`, v.bought && `${v.bought} bought`, v.refunded && `${v.refunded} refunded`].filter(Boolean);
  return h('section', { class: 'card' },
    h('h2', {}, 'NFTs bought'),
    h('p', { class: 'figure' }, String(total('bought'))),
    h('p', { class: 'small' }, `${total('studied')} studied, ${hbar(total('spentHbar'))} spent`),
    recent.length > 0 && h('p', { class: 'small fresh' }, `Since your last visit: ${recent.join(', ')}`),
  );
}

// ── Orders ───────────────────────────────────────────────────────

const STATUS = { active: 'Hunting', paused: 'Paused', completed: 'Completed', expired: 'Expired', cancelled: 'Cancelled' };
const statusTag = (order) => {
  const waiting = order.status === 'active' && (state.me.stopped || order.waitingFor);
  return h('span', { class: `tag ${waiting ? 'waiting' : order.status}` }, state.me.stopped && order.status === 'active' ? 'Stopped' : waiting ? 'Waiting' : STATUS[order.status]);
};

const orderList = () =>
  state.orders.length > 1 && h('nav', { 'aria-label': 'Your orders' }, h('ul', { class: 'orders', 'data-keep-scroll': 'orders' }, state.orders.map((o) =>
    h('li', {}, h('button', { type: 'button', class: o.id === state.selected ? 'order selected' : 'order', 'aria-current': o.id === state.selected ? 'true' : null, onClick: () => select(o.id).catch(() => {}) },
      picture(coverOf(o.spec), '', 200),
      h('span', { class: 'order-name' }, o.spec.collection),
      h('span', { class: 'small' }, `Up to ${hbar(o.spec.maxPriceHbar)}`),
      statusTag(o),
    )))));

function valueScale(price, low, high) {
  const max = Math.max(price, high) * 1.15;
  const at = (n) => `${Math.min(100, (100 * n) / max).toFixed(1)}%`;
  return h('div', { class: 'scale', role: 'img', 'aria-label': `Price ${hbar(price)}. Estimated value between ${hbar(low)} and ${hbar(high)}.` },
    h('div', { class: 'scale-track' },
      h('div', { class: 'scale-range', style: `left:${at(low)};width:${((100 * (high - low)) / max).toFixed(1)}%` }),
      h('div', { class: 'scale-price', style: `left:${at(price)}` }),
    ),
    h('p', { class: 'scale-text' }, h('span', { class: 'key price' }, `Price ${hbar(price)}`), h('span', { class: 'key range' }, `Estimated value ${plain(low)} to ${hbar(high)}`)),
  );
}

function purchaseBlock(p) {
  const labels = { pull: 'Allowance used', buy: 'Purchase', deliver: 'Delivery', refund: 'Refund' };
  const links = Object.entries(p.transactions).filter(([, tx]) => tx);
  return h('div', { class: `purchase ${p.state}` },
    h('p', {}, PURCHASE[p.state] ?? p.state),
    links.length > 0 && h('p', { class: 'small links' }, links.map(([k, tx]) => (tx.startsWith('dry-run') ? h('span', {}, `${labels[k]} (simulated)`) : link(explorer('transaction', tx), labels[k])))),
  );
}

/** [class, icon, short text] */
function outcome(s) {
  if (s.purchase?.state === 'delivered') return ['good', 'check', 'Bought'];
  if (s.purchase && !['failed', 'refunded'].includes(s.purchase.state)) return ['live', 'search', 'Buying'];
  if (s.purchase) return ['warn', 'x', 'Not bought'];
  if (s.status === 'running') return ['live', 'search', 'Studying'];
  if (s.status === 'failed') return ['warn', 'x', 'Will try again'];
  return (s.result?.decision?.buy ?? s.verdict === 'buy') ? ['good', 'check', 'Approved'] : ['', 'x', 'Not bought'];
}

function studyCard(s) {
  const [kind, iconName, text] = outcome(s);
  const running = s.status === 'running';
  const step = s.result?.steps?.at(-1);
  return h('li', {}, h('button', { type: 'button', class: 'study', onClick: () => openDialog(s.id) },
    h('span', { class: running ? 'study-picture scanning' : 'study-picture' }, picture(s.image, '', 500), h('span', { class: `verdict ${kind}` }, icon(iconName, 14), text)),
    h('span', { class: 'study-line' }, h('span', { class: 'study-name' }, nftName(s)), h('span', { class: 'study-price' }, hbar(s.priceHbar))),
    !running && s.result?.valueLowHbar > 0 && h('span', { class: 'small worth' }, `Worth ${plain(s.result.valueLowHbar)} to ${hbar(s.result.valueHighHbar)}, ${s.result.confidencePercent} % sure`),
    h('span', { class: 'small clamp' }, running ? (step ? (TOOLS[step.tool] ?? step.tool) : 'Starting') : s.result?.headline ?? ago(s.createdAt)),
  ));
}

const openDialog = (id) => { state.study = id; render(); document.getElementById('close-study')?.focus(); };

const discardedCard = (e) =>
  h('li', {}, h('button', { type: 'button', class: 'study discarded', onClick: () => openDialog(e.id) },
    h('span', { class: 'study-picture' }, picture(e.data.image, '', 500), h('span', { class: 'verdict' }, icon('x', 14), 'Does not fit')),
    h('span', { class: 'study-line' }, h('span', { class: 'study-name' }, nftName(e.data)), e.data.priceHbar !== null && h('span', { class: 'study-price' }, hbar(e.data.priceHbar))),
    h('span', { class: 'small reason' }, discardText(e.data))));

function dialog({ title, image, scanning, body }) {
  const close = () => { state.study = null; render(); };
  return h('div', { class: 'overlay', 'data-keep-scroll': 'study', onClick: (e) => { if (e.target === e.currentTarget) close(); } },
    h('article', { class: 'dialog', role: 'dialog', 'aria-modal': 'true', 'aria-label': title },
      h('div', { class: scanning ? 'dialog-picture scanning' : 'dialog-picture' }, picture(image, title, 900)),
      h('div', { class: 'dialog-body' },
        h('div', { class: 'dialog-head' }, h('h2', {}, title), iconButton('x', 'Close', close, { id: 'close-study' })),
        body,
      ),
    ),
  );
}

const discardedDialog = ({ data: d, at }) => dialog({
  title: nftName(d),
  image: d.image,
  body: [
    h('p', { class: 'small' }, `${d.priceHbar === null ? 'Sold in another token' : hbar(d.priceHbar)}, seen ${ago(at)}`),
    h('p', { class: 'verdict' }, icon('x', 14), 'Does not fit your order'),
    h('p', { class: 'headline' }, discardText(d)),
    h('h3', {}, 'What it checked'),
    checkList(discardChecks(d)),
    d.attributes?.length > 0 && [h('h3', {}, 'All its traits'), sawTable([...d.attributes.map((a) => [a.type, a.value]), ...(d.rarityRank ? [['Rarity rank', plain(d.rarityRank)]] : [])])],
    h('p', { class: 'small' }, 'These checks are done in code, so it was not sent to the AI.'),
  ],
});

function studyDialog(s) {
  const r = s.result ?? {};
  const running = s.status === 'running';
  const steps = r.steps ?? [];
  const [kind, iconName] = outcome(s);
  const checks = decisionChecks(r.decision);
  const verdict = running ? 'Studying it now' : s.status === 'failed' ? 'Could not finish, it will try again' : r.decision?.buy ? 'Approved to buy' : decisionText(r.decision);
  return dialog({
    title: nftName(s),
    image: s.image,
    scanning: running,
    body: [
      h('p', { class: 'small' }, `${hbar(s.priceHbar)}, ${ago(s.createdAt)}`),
      h('p', { class: `verdict ${kind}` }, icon(iconName, 14), verdict),
      r.headline && h('p', { class: 'headline' }, r.headline),
      r.valueLowHbar > 0 && valueScale(s.priceHbar, r.valueLowHbar, r.valueHighHbar),
      s.purchase && purchaseBlock(s.purchase),
      r.reasoning?.length > 0 && [h('h3', {}, 'How it reasoned'), numbered(r.reasoning)],
      checks.length > 0 && [h('h3', {}, 'The final check'), checkList(checks)],
      steps.length > 0 && [h('h3', {}, running ? 'What it is looking up' : 'What it looked up'), h('ol', { class: 'thinking' }, steps.map((x) =>
        h('li', {}, h('h4', {}, `${TOOLS[x.tool] ?? x.tool}${x.input?.value ? `: ${readable(x.input.value)}` : ''}`), h('p', {}, x.why), x.error ? h('p', { class: 'small' }, 'No data') : sawTable(x.saw))))],
      r.findings?.length > 0 && [h('h3', {}, 'What each thing told it'), r.findings.map((f) => h('div', { class: 'finding' }, h('h4', {}, f.source), h('p', {}, f.fact), h('p', { class: 'meaning' }, f.meaning)))],
      r.risks?.length > 0 && [h('h3', {}, 'What could make it wrong'), h('ul', { class: 'risks' }, r.risks.map((x) => h('li', {}, x)))],
      !checks.length && r.confidencePercent !== undefined && h('p', { class: 'small' }, `Confidence in the estimate: ${r.confidencePercent} %`),
    ],
  });
}

/** Everything else an entry knows, below its title. */
function eventExtra(e) {
  const { data: d } = e;
  switch (e.type) {
    case 'rule_confirmed':
      return [h('p', { class: 'small' }, `“${d.rule}”`), d.order && foldable(`e${e.id}`, 'The order and how it understood it', [facts(d.order), understanding(d.order.understanding ?? {})])];
    case 'scan':
      return d.cheapest?.length > 0 && h('ul', { class: 'thumbs' }, d.cheapest.map((x) =>
        h('li', {}, picture(x.image, '', 160), h('div', {}, h('p', {}, `${nftName(x)}, ${hbar(x.priceHbar)}`), h('p', { class: 'small' }, scanText(x.result))))));
    case 'study': {
      const checks = decisionChecks(d.decision);
      return [
        d.valueLowHbar > 0 && h('p', { class: 'small' }, `Estimated value ${plain(d.valueLowHbar)} to ${hbar(d.valueHighHbar)}, ${d.confidencePercent} % sure`),
        !d.decision?.buy && h('p', { class: 'small warn-text' }, decisionText(d.decision)),
        foldable(`e${e.id}`, 'How it decided', [d.reasoning?.length > 0 && numbered(d.reasoning), checks.length > 0 && checkList(checks)]),
        button('Open the full study', () => openDialog(e.studyId), { kind: 'quiet inline-button' }),
      ];
    }
    case 'listing_discarded':
      return [foldable(`e${e.id}`, 'What it checked', checkList(discardChecks(d)))];
    default:
      return null;
  }
}

function timeline(events) {
  return h('ol', { class: 'timeline' }, events.map((e) => {
    const [title, detail] = eventText(e);
    return h('li', {},
      h('time', { datetime: new Date(e.at).toISOString() }, time(e.at)),
      h('div', {},
        h('p', {}, title),
        detail && h('p', { class: 'small' }, detail),
        eventExtra(e),
        h('p', { class: 'small' }, !e.hcs ? 'Waiting to be recorded on Hedera' : e.hcs.txId.startsWith('dry-run') ? 'Recorded (simulated)' : link(explorer('transaction', e.hcs.txId), `Encrypted on Hedera, message ${e.hcs.sequence}`)),
      ),
    );
  }));
}

function emptyOrders() {
  return h('section', { class: 'browse' },
    h('div', {}, h('h2', {}, 'Pick a collection to start'), h('p', { class: 'small' }, 'The most traded on SentX this month that Sharkly can buy from, with their floor price')),
    h('ul', { class: 'grid' }, state.collections.slice(0, 18).map((c) =>
      h('li', {}, h('button', { type: 'button', class: 'study', onClick: () => { state.tab = 'chat'; suggest(c); } },
        h('span', { class: 'study-picture' }, picture(c.image, '', 500)),
        h('span', { class: 'study-line' }, h('span', { class: 'study-name' }, c.name), h('span', { class: 'study-price' }, hbar(c.floor))),
      )))),
  );
}

function detailView() {
  if (!state.detail) return emptyOrders();
  const { order, studies, events } = state.detail;
  const { spec } = order;
  const live = ['active', 'paused'].includes(order.status);
  const seen = [
    ...studies.map((s) => ({ at: s.createdAt, card: studyCard(s) })),
    ...events.filter((e) => e.type === 'listing_discarded').map((e) => ({ at: e.at, card: discardedCard(e) })),
  ].sort((a, b) => b.at - a.at);
  const hunting = order.status === 'active' && !state.me.stopped && !order.waitingFor;
  return [
    h('section', { class: 'hunt' },
      h('div', { class: hunting ? 'hunt-cover scanning' : 'hunt-cover' }, picture(coverOf(spec), spec.collection, 900)),
      h('div', { class: 'hunt-body' },
        h('div', { class: 'hunt-head' }, statusTag(order), h('span', { class: 'small' }, `${order.bought} of ${spec.quantity} bought`), hunting && h('span', { class: 'small', id: 'checked' })),
        h('h1', {}, link(explorer('token', spec.token), spec.collection)),
        h('blockquote', {}, order.rule),
        order.waitingFor && h('p', { class: 'notice warn' }, WAITING[order.waitingFor] ?? order.waitingFor),
        facts(spec),
        live && h('div', { class: 'row' },
          order.status === 'active' ? button('Pause', () => orderAction(order, 'pause'), { name: 'pause', iconName: 'pause' }) : button('Resume', () => orderAction(order, 'resume'), { kind: 'primary', name: 'resume', iconName: 'play' }),
          button('Change', () => { state.composer = emptyComposer(order.id, order.rule); state.tab = 'chat'; render(); document.getElementById('rule').focus(); }, { iconName: 'pencil' }),
          button('Cancel order', () => orderAction(order, 'cancel'), { kind: 'quiet', name: 'cancel' }),
        ),
      ),
    ),
    spec.understanding && h('section', { class: 'understood' }, h('h2', {}, 'How it understood you'), h('p', {}, spec.understanding.message), understanding(spec.understanding)),
    h('section', {},
      h('h2', {}, 'NFTs it has seen'),
      seen.length === 0
        ? h('p', { class: 'nothing' }, live ? 'Nothing new for sale yet. Every NFT of this collection that goes on sale will appear here, with what Sharkly did and why.' : 'No NFT fitted this rule')
        : h('ul', { class: 'grid' }, seen.map((x) => x.card)),
    ),
    h('section', {}, h('h2', {}, 'Activity'), timeline(events)),
  ];
}

const tab = (id, iconName, text) =>
  h('button', { type: 'button', class: state.tab === id ? 'selected' : '', 'aria-current': state.tab === id ? 'page' : null, onClick: () => { state.tab = id; render(); window.scrollTo(0, 0); } }, icon(iconName), text);

function panel() {
  const study = state.study && state.detail?.studies.find((s) => s.id === state.study);
  const discarded = state.study && state.detail?.events.find((e) => e.id === state.study && e.type === 'listing_discarded');
  return [
    topBar(),
    h('div', { class: `panel show-${state.tab} ${state.detail ? '' : 'first-time'}` },
      chat(),
      h('main', { class: 'board' },
        state.me.stopped && h('p', { class: 'notice warn' }, 'Sharkly is stopped and will not buy anything until you start it again'),
        notice(),
        h('div', { class: 'cards' }, limitCard(), visitCard(), historyCard()),
        orderList(),
        detailView(),
      ),
    ),
    h('nav', { class: 'tabs', 'aria-label': 'Sections' }, tab('chat', 'chat', 'Chat'), tab('orders', 'target', 'Orders')),
    study ? studyDialog(study) : discarded && discardedDialog(discarded),
  ].filter(Boolean);
}

const cover = () =>
  landing({ settings: state.settings, collections: state.collections, notice: notice(), connect: () => button('Connect your wallet', signIn, { kind: 'primary large', name: 'connect' }) });

let talkLength = 0;
function render() {
  // The whole view is rebuilt, so keep what the person was doing.
  const active = document.activeElement;
  const focus = active?.id && { id: active.id, start: active.selectionStart, end: active.selectionEnd };
  const amount = document.getElementById('amount')?.value;
  const talkTop = document.getElementById('talk')?.scrollTop;
  const scrolls = [...root.querySelectorAll('[data-keep-scroll]')].map((el) => [el.dataset.keepScroll, el.scrollLeft, el.scrollTop]);

  root.replaceChildren(...[state.me ? panel() : cover()].flat());
  document.body.classList.toggle('locked', Boolean(state.me && state.study));

  const amountField = document.getElementById('amount');
  if (amountField && amount !== undefined && state.busy !== 'allowance') amountField.value = amount;
  for (const [name, left, top] of scrolls) root.querySelector(`[data-keep-scroll="${name}"]`)?.scrollTo(left, top);
  const talk = document.getElementById('talk');
  if (talk) {
    // An answer is read from its start; anything else that is new, at the end.
    const c = state.composer;
    const length = c.conversation.length + c.steps.length + (c.busy ? 0.5 : 0);
    const answer = !c.busy && c.conversation.at(-1)?.role === 'assistant' && [...talk.querySelectorAll('.turn')].at(-1);
    talk.scrollTop = length === talkLength || !length ? (talkTop ?? 0) : answer ? answer.offsetTop - talk.offsetTop - 12 : talk.scrollHeight;
    talkLength = length;
  }
  showChecked();
  if (focus) {
    const el = document.getElementById(focus.id);
    el?.focus({ preventScroll: true });
    if (typeof focus.start === 'number') el?.setSelectionRange?.(focus.start, focus.end);
  }
}

document.addEventListener('keydown', (e) => {
  if (e.key !== 'Escape' || !state.study) return;
  state.study = null;
  render();
});

try {
  state.settings = await get('/config');
  const pictures = get('/showcase').then((r) => (state.collections = r.collections)).catch(() => {});
  await loadPanel().catch((err) => {
    if (![401, 403].includes(err.status)) throw err;
  });
  if (state.orders.length) state.tab = 'orders';
  render();
  await pictures;
  render();
} catch (err) {
  root.replaceChildren(h('p', { class: 'notice error fatal' }, err.message));
}
