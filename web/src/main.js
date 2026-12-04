import { get, post } from './api.js';
import { h, link } from './dom.js';
import { ago, date, decisionText, eventText, hbar, imageUrl, nftName, plain, PURCHASE, time, TOOLS, WAITING } from './format.js';

const root = document.getElementById('app');
const state = {
  settings: null,
  me: null,
  orders: [],
  selected: null, // order id
  detail: null, // { order, studies, events }
  composer: null, // { conversation, draft, replaces, busy, error }
  notice: null,
  busy: null,
};
const emptyComposer = (replaces = null, text = '') => ({ conversation: [], draft: null, replaces, text, busy: false, error: null });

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

async function sendRule(text) {
  const c = state.composer;
  if (!text.trim() || c.busy) return;
  Object.assign(c, { busy: true, error: null, text: '' });
  c.conversation.push({ role: 'user', text: text.trim() });
  render();
  try {
    const result = await post('/orders/interpret', { conversation: c.conversation });
    c.conversation.push({ role: 'assistant', text: result.message });
    c.draft = result.status === 'ready' ? result.order : null;
  } catch (err) {
    c.conversation.pop();
    Object.assign(c, { error: err.message, text });
  } finally {
    c.busy = false;
    render();
    document.getElementById('rule')?.focus();
  }
}

const confirmDraft = () =>
  act('confirm', async () => {
    const { draft, replaces } = state.composer;
    const { order } = await post(`/orders/${draft.id}/confirm`, replaces ? { replaces } : {});
    state.composer = emptyComposer();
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
}

// ── Views ────────────────────────────────────────────────────────

const button = (text, onClick, { kind = '', name, ...props } = {}) =>
  h('button', { class: `button ${kind}`, type: 'button', onClick, disabled: Boolean(state.busy), ...props }, state.busy && state.busy === name ? 'One moment…' : text);

const notice = () => state.notice && h('p', { class: `notice ${state.notice.kind}`, role: 'status' }, state.notice.text);
const dryRunBanner = () =>
  state.settings.dryRun && h('p', { class: 'banner' }, 'Simulation mode: Sharkly studies the real market, but sends no transaction and spends nothing.');

function landing() {
  const { limits } = state.settings;
  const step = (title, text) => h('li', {}, h('h3', {}, title), h('p', {}, text));
  return h('div', { class: 'landing' },
    h('header', { class: 'landing-top' }, h('img', { src: '/logo.png', alt: '', width: 40, height: 40 }), h('span', { class: 'brand' }, 'Sharkly')),
    h('main', {},
      h('section', { class: 'hero' },
        h('div', {},
          h('h1', {}, 'Say which NFT you want and Sharkly hunts it for you'),
          h('p', { class: 'lead' }, 'It watches SentX day and night, studies every NFT that fits your rule and buys it only when the price makes sense. You see each reason behind each decision.'),
          state.settings.signInOpen
            ? [button('Connect your wallet', signIn, { kind: 'primary large', name: 'connect' }), h('p', { class: 'small' }, 'Connecting asks for a signature. It is free and moves no funds.')]
            : h('p', { class: 'soon' }, 'Opening soon'),
          notice(),
        ),
        h('figure', { class: 'sample' },
          h('p', { class: 'sample-rule' }, '“One Sartie under 110 HBAR before Christmas. Floor price is fine.”'),
          h('ul', {},
            h('li', {}, 'Seven common ones sold yesterday at 100 HBAR.'),
            h('li', {}, 'This one asks 104, with 11 more listed up to 10 % above.'),
            h('li', {}, 'The best collection offer is 80 HBAR.'),
          ),
          h('figcaption', {}, 'From a real study of Sartie #1521, on 4 December 2026. Sharkly did not buy it.'),
        ),
      ),
      h('section', {},
        h('h2', {}, 'How it works'),
        h('ol', { class: 'steps' },
          step('Set a spending limit', 'Sign one HBAR allowance. Hedera itself stops Sharkly from spending more, and you can revoke it whenever you want.'),
          step('Write your rule', 'Use your own words. Sharkly shows what it understood and starts only when you confirm.'),
          step('Get on with your day', 'Come back whenever you like: every NFT it looked at and every reason is waiting in your history.'),
        ),
      ),
      h('section', { class: 'before' },
        h('h2', {}, 'Read this before you start'),
        h('ul', {},
          h('li', {}, 'This is an educational beta. NFTs can lose all their value, and an estimate can be wrong.'),
          h('li', {}, 'SentX sells to the account that signs, so the HBAR and the NFT pass through the agent account for a few seconds before reaching you.'),
          h('li', {}, `Each purchase is limited to ${hbar(limits.perPurchaseHbar)} and each wallet to ${hbar(limits.perDayHbar)} a day. Sharkly charges no fee.`),
          h('li', {}, 'Your history is encrypted on Hedera with your own key. The server keeps a copy of that key to write for you, so whoever runs it could technically read it.'),
        ),
      ),
    ),
    h('footer', {}, link('https://github.com/aguillee/sharkly-agent', 'Source code'), h('span', {}, 'Not affiliated with SentX or Hedera.')),
  );
}

function topBar() {
  const { me } = state;
  return h('header', { class: 'top' },
    h('span', { class: 'brand' }, h('img', { src: '/logo.png', alt: '', width: 32, height: 32 }), 'Sharkly'),
    h('div', { class: 'top-actions' },
      me.stopped
        ? button('Start the agent again', () => act('start', async () => { await post('/start'); await refreshMe(); }), { name: 'start' })
        : button('Stop everything', stopEverything, { kind: 'danger', name: 'stop' }),
      link(explorer('account', me.accountId), me.accountId, { class: 'account' }),
      button('Sign out', signOut, { kind: 'quiet' }),
    ),
  );
}

function allowanceCard() {
  // A real permission has no place in a simulation, so do not offer to sign one.
  if (state.settings.dryRun) {
    return h('section', { class: 'card' },
      h('h2', {}, 'Spending limit'),
      h('p', { class: 'small' }, 'In simulation mode there is nothing to sign. Live, you choose here the most Sharkly may spend.'),
    );
  }
  const { allowance } = state.me;
  const remaining = allowance?.remainingHbar ?? 0;
  const input = h('input', { id: 'amount', type: 'number', min: '1', step: '1', value: String(remaining > 0 && remaining < 1e6 ? Math.ceil(remaining) : state.settings.limits.perPurchaseHbar), inputMode: 'numeric' });
  const submit = (e) => {
    e.preventDefault();
    const amount = Number(input.value);
    if (amount > 0 && Number.isFinite(amount)) setAllowance(amount);
  };
  return h('section', { class: 'card' },
    h('h2', {}, 'Spending limit'),
    allowance
      ? h('p', { class: 'figure' }, remaining > 1e9 ? 'No limit' : hbar(remaining))
      : h('p', {}, 'Hedera is not answering right now. Your limit has not changed.'),
    allowance && h('p', { class: 'small' },
      remaining === 0
        ? 'Sharkly cannot buy yet. Choose the most it may spend in total.'
        : allowance.usableHbar < remaining
          ? `Sharkly can use ${hbar(allowance.usableHbar)} of it, because that is your balance.`
          : 'Left for Sharkly to spend. It goes down with each purchase.'),
    h('form', { class: 'inline', onSubmit: submit },
      h('label', { for: 'amount' }, 'New limit in HBAR'),
      input,
      button('Sign in wallet', null, { type: 'submit', kind: remaining ? '' : 'primary', name: 'allowance' }),
      remaining > 0 && button('Revoke', () => setAllowance(0), { kind: 'quiet' }),
    ),
  );
}

function orderSummary(order) {
  const { spec } = order;
  const row = (term, value) => h('div', {}, h('dt', {}, term), h('dd', {}, value));
  return h('dl', { class: 'summary' },
    row('Collection', link(explorer('token', spec.token), `${spec.collection} (${spec.token})`)),
    row('Maximum price', `${hbar(spec.maxPriceHbar)} each`),
    row('How many', String(spec.quantity)),
    spec.traits.length > 0 && row('Traits', spec.traits.map((t) => `${t.type}: ${t.values.join(' or ')}`).join(', ')),
    spec.maxRarityRank && row('Rarity', `Rank ${plain(spec.maxRarityRank)} or rarer`),
    row('When to buy', spec.minDiscountPercent ? `At least ${plain(spec.minDiscountPercent)} % below its conservative value` : 'At a fair price'),
    spec.preferences && row('Also', spec.preferences),
    row('Until', date(spec.expiresAt)),
  );
}

function composerCard() {
  const c = state.composer;
  const started = c.conversation.length > 0;
  const field = h('textarea', {
    id: 'rule', rows: started ? 2 : 3, maxlength: '1000', disabled: c.busy,
    placeholder: started ? 'Write your answer' : 'One Earthlings pin under 80 HBAR before the end of the year',
    onInput: () => (c.text = field.value),
    onKeydown: (e) => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); sendRule(field.value); } },
  });
  field.value = c.text ?? '';
  return h('section', { class: 'card' },
    h('h2', {}, c.replaces ? 'Change the rule' : 'New order'),
    h('div', { class: 'talk', 'aria-live': 'polite' },
      c.conversation.map((m) => h('p', { class: `says ${m.role}` }, m.text)),
      c.busy && h('p', { class: 'says assistant waiting' }, 'Reading your rule and checking the collection…'),
    ),
    c.draft && h('div', { class: 'draft' },
      orderSummary(c.draft),
      h('p', { class: 'small' }, 'Once you confirm, Sharkly buys on its own when it finds a match, without asking again.'),
      h('div', { class: 'row' }, button('Confirm and start', confirmDraft, { kind: 'primary', name: 'confirm' })),
    ),
    h('form', { onSubmit: (e) => { e.preventDefault(); sendRule(field.value); } },
      h('label', { for: 'rule' }, c.draft ? 'Change something' : started ? 'Your answer' : 'What do you want to buy, and up to what price?'),
      field,
      c.error && h('p', { class: 'notice error' }, c.error),
      h('div', { class: 'row' },
        h('button', { class: `button ${c.draft ? '' : 'primary'}`, type: 'submit', disabled: c.busy }, 'Send'),
        (started || c.replaces) && !c.busy && button('Start over', () => { state.composer = emptyComposer(); render(); }, { kind: 'quiet' }),
      ),
    ),
  );
}

const STATUS = { active: 'Hunting', paused: 'Paused', completed: 'Completed', expired: 'Expired', cancelled: 'Cancelled' };
const statusTag = (order) => {
  const waiting = order.status === 'active' && (state.me.stopped || order.waitingFor);
  return h('span', { class: `tag ${waiting ? 'waiting' : order.status}` }, state.me.stopped && order.status === 'active' ? 'Stopped' : waiting ? 'Waiting' : STATUS[order.status]);
};

function orderList() {
  return h('section', { class: 'card' },
    h('h2', {}, 'Your orders'),
    state.orders.length === 0
      ? h('p', { class: 'small' }, 'Confirm your first order and it will appear here.')
      : h('ul', { class: 'orders' }, state.orders.map((o) =>
          h('li', {}, h('button', { type: 'button', class: o.id === state.selected ? 'order selected' : 'order', 'aria-current': o.id === state.selected ? 'true' : null, onClick: () => select(o.id).catch(() => {}) },
            h('span', { class: 'order-name' }, o.spec.collection), statusTag(o),
            h('span', { class: 'order-info' }, `Up to ${hbar(o.spec.maxPriceHbar)}. ${o.bought} of ${o.spec.quantity} bought, ${o.studied} studied.`),
          )))),
  );
}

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

function studyCard(s, openIds) {
  const r = s.result ?? {};
  const src = imageUrl(s.image);
  const running = s.status === 'running';
  const steps = r.steps ?? [];
  const outcome = running ? 'Studying' : s.status === 'failed' ? 'Could not finish, it will try again' : s.verdict === 'buy' ? 'Approved to buy' : decisionText(r.decision);
  return h('article', { class: 'study' },
    h('div', { class: 'study-head' },
      src ? h('img', { src, alt: '', width: 72, height: 72, loading: 'lazy', onError: (e) => e.target.replaceWith(h('div', { class: 'no-image' })) }) : h('div', { class: 'no-image' }),
      h('div', {},
        h('h3', {}, nftName(s)),
        h('p', { class: 'small' }, `${hbar(s.priceHbar)}, ${ago(s.createdAt)}`),
        h('p', { class: `outcome ${running ? 'running' : s.verdict ?? 'failed'}` }, outcome),
      ),
    ),
    r.headline && h('p', { class: 'headline' }, r.headline),
    r.valueLowHbar > 0 && valueScale(s.priceHbar, r.valueLowHbar, r.valueHighHbar),
    s.purchase && purchaseBlock(s.purchase),
    running
      ? h('ol', { class: 'thinking' }, steps.map((x) => h('li', {}, h('strong', {}, TOOLS[x.tool] ?? x.tool), h('span', {}, x.why))))
      : steps.length > 0 && h('details', { 'data-id': s.id, open: openIds.has(s.id) },
          h('summary', {}, 'See how it got there'),
          h('h4', {}, 'What it looked up'),
          h('ol', { class: 'thinking' }, steps.map((x) => h('li', {}, h('strong', {}, `${TOOLS[x.tool] ?? x.tool}${x.input?.value ? `: ${x.input.value}` : ''}`), h('span', {}, x.why), x.error && h('span', {}, 'No data')))),
          r.findings?.length > 0 && h('h4', {}, 'What it concluded'),
          r.findings?.map((f) => h('div', { class: 'finding' }, h('strong', {}, f.source), h('p', {}, f.fact), h('p', { class: 'meaning' }, f.meaning))),
          r.confidencePercent !== undefined && h('p', {}, `Confidence in the estimate: ${r.confidencePercent} %`),
          r.risks?.length > 0 && [h('h4', {}, 'What could make it wrong'), h('ul', {}, r.risks.map((x) => h('li', {}, x)))],
        ),
  );
}

function timeline(events) {
  return h('ol', { class: 'timeline' }, events.map((e) => {
    const [title, detail] = eventText(e);
    return h('li', {},
      h('time', { datetime: new Date(e.at).toISOString() }, time(e.at)),
      h('div', {},
        h('p', {}, title),
        detail && h('p', { class: 'small' }, detail),
        h('p', { class: 'small' }, !e.hcs ? 'Waiting to be recorded on Hedera' : e.hcs.txId.startsWith('dry-run') ? 'Recorded (simulated)' : link(explorer('transaction', e.hcs.txId), `Encrypted on Hedera, message ${e.hcs.sequence}`)),
      ),
    );
  }));
}

function detailView() {
  if (!state.detail) {
    return h('section', { class: 'card empty' },
      h('h2', {}, 'Nothing hunting yet'),
      h('p', {}, 'Set a spending limit, then write your first order. Here you will follow what Sharkly looks at and why.'),
    );
  }
  const { order, studies, events } = state.detail;
  const openIds = new Set([...root.querySelectorAll('details[open][data-id]')].map((d) => d.dataset.id));
  const live = ['active', 'paused'].includes(order.status);
  return h('section', { class: 'detail' },
    h('div', { class: 'card' },
      h('div', { class: 'detail-head' }, h('h2', {}, order.spec.collection), statusTag(order)),
      h('blockquote', {}, order.rule),
      order.waitingFor && h('p', { class: 'notice warn' }, WAITING[order.waitingFor] ?? order.waitingFor),
      orderSummary(order),
      live && h('div', { class: 'row' },
        order.status === 'active' ? button('Pause', () => orderAction(order, 'pause'), { name: 'pause' }) : button('Resume', () => orderAction(order, 'resume'), { kind: 'primary', name: 'resume' }),
        button('Change the rule', () => { state.composer = emptyComposer(order.id, order.rule); render(); document.getElementById('rule').focus(); }),
        button('Cancel order', () => orderAction(order, 'cancel'), { kind: 'quiet', name: 'cancel' }),
      ),
    ),
    h('div', { class: 'card' },
      h('h2', {}, 'NFTs studied'),
      studies.length === 0
        ? h('p', { class: 'small' }, live ? 'None yet. When one fits your rule, you will see Sharkly study it here, step by step.' : 'No NFT fitted this rule.')
        : studies.map((s) => studyCard(s, openIds)),
    ),
    h('div', { class: 'card' }, h('h2', {}, 'Activity'), timeline(events)),
  );
}

function historyCard() {
  const { me } = state;
  const published = me.topicId && me.topicId !== 'dry-run';
  return h('section', { class: 'card' },
    h('h2', {}, 'Your history on Hedera'),
    h('p', { class: 'small' }, published
      ? ['Everything Sharkly does for you is written, encrypted, in ', link(explorer('topic', me.topicId), `topic ${me.topicId}`), '.']
      : state.settings.dryRun
        ? 'In simulation mode nothing is written on Hedera.'
        : 'Your encrypted record is created with your first order.'),
    published && h('div', { class: 'row' },
      button('Check it', checkHistory, { name: 'verify' }),
      h('a', { class: 'button quiet', href: '/api/audit/key', download: '' }, 'Download my key'),
    ),
  );
}

function lastVisit() {
  const { lastVisit: v } = state.me;
  const parts = [
    v.studied && `${v.studied} NFT${v.studied > 1 ? 's' : ''} studied`,
    v.bought && `${v.bought} bought`,
    v.refunded && `${v.refunded} refunded`,
  ].filter(Boolean);
  return parts.length > 0 && h('p', { class: 'since' }, `Since your last visit, ${ago(v.at)}: ${parts.join(', ')}.`);
}

const panel = () => [
  topBar(),
  h('main', { class: 'panel' },
    h('div', { class: 'messages' }, dryRunBanner(), state.me.stopped && h('p', { class: 'notice warn' }, 'Sharkly is stopped. It will not buy anything until you start it again.'), notice(), lastVisit()),
    h('div', { class: 'side' }, allowanceCard(), composerCard(), orderList(), historyCard()),
    detailView(),
  ),
];

function render() {
  // The whole view is rebuilt, so keep what the person was doing.
  const active = document.activeElement;
  const focus = active?.id && { id: active.id, start: active.selectionStart, end: active.selectionEnd };
  const amount = document.getElementById('amount')?.value;
  root.replaceChildren(...[state.me ? panel() : landing()].flat());
  const amountField = document.getElementById('amount');
  if (amountField && amount !== undefined && state.busy !== 'allowance') amountField.value = amount;
  if (focus) {
    const el = document.getElementById(focus.id);
    el?.focus({ preventScroll: true });
    if (typeof focus.start === 'number') el?.setSelectionRange?.(focus.start, focus.end);
  }
}

try {
  state.settings = await get('/config');
  await loadPanel().catch((err) => {
    if (![401, 403].includes(err.status)) throw err;
  });
  render();
} catch (err) {
  root.replaceChildren(h('p', { class: 'notice error fatal' }, err.message));
}
