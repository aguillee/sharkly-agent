import { accountView } from './account.js';
import { closeDialog, loadPanel, showPulse, signIn } from './actions.js';
import { get } from './api.js';
import { chatView } from './chat.js';
import { openedDialog } from './dialog.js';
import { h } from './dom.js';
import { landing } from './landing.js';
import { liveView } from './live.js';
import { nftsView } from './nfts.js';
import { orderView } from './order.js';
import { orderNav, phoneTabs, phoneTop, sidebar } from './shell.js';
import { render, setRender, state } from './store.js';
import { button, notice } from './ui.js';

const root = document.getElementById('app');

const views = {
  chat: chatView,
  live: liveView,
  account: accountView,
  nfts: nftsView,
  order: () => (state.detail ? orderView() : chatView()),
};

const panel = () => [
  phoneTop(),
  h('div', { class: 'panel' },
    sidebar(),
    h('div', { class: `content on-${state.view}` },
      !['order', 'account', 'nfts'].includes(state.view) && notice(),
      state.view === 'order' && state.orders.length > 1 && h('div', { class: 'phone-orders' }, orderNav()),
      views[state.view]())),
  phoneTabs(),
  openedDialog(state),
];

const cover = () =>
  landing({ settings: state.settings, collections: state.collections, counts: state.totals, notice: notice(), connect: () => button('Connect your wallet', signIn, { kind: 'primary large', name: 'connect' }) });

let talkLength = 0;
setRender(() => {
  // The whole view is rebuilt, so keep what the person was doing.
  const active = document.activeElement;
  const focus = active?.id && { id: active.id, start: active.selectionStart, end: active.selectionEnd };
  const amount = document.getElementById('amount')?.value;
  const talkTop = document.getElementById('talk')?.scrollTop;
  const scrolls = [...root.querySelectorAll('[data-keep-scroll]')].map((el) => [el.dataset.keepScroll, el.scrollLeft, el.scrollTop]);

  root.replaceChildren(...[state.me ? panel() : cover()].flat().filter(Boolean));
  document.body.classList.toggle('locked', Boolean(state.me && state.study));

  const amountField = document.getElementById('amount');
  if (amountField && amount !== undefined && state.busy !== 'allowance') amountField.value = amount;
  for (const [name, left, top] of scrolls) for (const el of root.querySelectorAll(`[data-keep-scroll="${name}"]`)) el.scrollTo(left, top);
  const talk = document.getElementById('talk');
  if (talk) {
    // An answer is read from its start; anything else that is new, at the end.
    const c = state.composer;
    const length = c.conversation.length + c.steps.length + (c.busy ? 0.5 : 0);
    const answer = !c.busy && c.conversation.at(-1)?.role === 'assistant' && [...talk.querySelectorAll('.turn')].at(-1);
    talk.scrollTop = length === talkLength ? (talkTop ?? 0) : answer ? answer.offsetTop - talk.offsetTop - 24 : talk.scrollHeight;
    talkLength = length;
  }
  const field = document.getElementById('rule');
  if (field) {
    // The field grows with the text, up to a limit set in the styles.
    const grow = () => { field.style.height = 'auto'; field.style.height = `${field.scrollHeight}px`; };
    field.addEventListener('input', grow);
    grow();
  }
  showPulse();
  if (focus) {
    const el = document.getElementById(focus.id);
    el?.focus({ preventScroll: true });
    if (typeof focus.start === 'number') el?.setSelectionRange?.(focus.start, focus.end);
  }
});

document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape' && state.study) closeDialog();
});

try {
  state.settings = await get('/config');
  const pictures = get('/showcase').then((r) => (state.collections = r.collections)).catch(() => {});
  const loadTotals = () => get('/totals').then((t) => { state.totals = t; if (root.childElementCount) render(); }).catch(() => {});
  loadTotals();
  setInterval(loadTotals, 60_000);
  await loadPanel().catch((err) => {
    if (![401, 403].includes(err.status)) throw err;
  });
  render();
  await pictures;
  if (!state.me || state.view === 'chat') render();
} catch (err) {
  root.replaceChildren(h('p', { class: 'notice error fatal' }, err.message));
}
