import { deleteChat, deleteOrder, go, newChat, openChat, openOrder, pulse, renameChat, signOut, startAgain, stopEverything } from './actions.js';
import { balanceHbar, limitText } from './account.js';
import { dayBars } from './live.js';
import { statusOf } from './order.js';
import { render, state } from './store.js';
import { button, coverOf, explorer, h, hbar, icon, iconButton, picture, titleOf } from './ui.js';

const brand = () => h('span', { class: 'brand' }, h('img', { src: '/sharkly-icon.png', alt: '', width: 32, height: 32 }), 'Sharkly');

/** Under "Wallet and limit": the HBAR in the wallet and, with real money, what Sharkly may still take. */
function walletLine() {
  const balance = balanceHbar();
  const inWallet = balance === null ? null : `${hbar(balance)} in wallet`;
  if (state.settings.dryRun) return inWallet ?? 'No money moves';
  return [inWallet, `${limitText()} to spend`].filter(Boolean).join(' · ');
}

/** The HBAR in the wallet, short enough to sit beside "Wallet". */
function walletShort() {
  const balance = balanceHbar();
  return balance === null ? '' : hbar(balance);
}

const current = (on) => ({ class: on ? 'selected' : '', 'aria-current': on ? 'page' : null });

function orderItem(o) {
  const [kind, text] = statusOf(o);
  const open = state.view === 'order' && state.detail?.order.id === o.id;
  if (state.deleting === o.id) {
    const live = ['active', 'paused'].includes(o.status);
    return h('li', { class: 'deleting' }, h('p', {}, live ? 'Stop this order and delete it?' : 'Delete this order?'),
      h('div', { class: 'row' }, button('Delete', () => deleteOrder(o), { kind: 'stop', name: 'delete' }), button('Keep', () => { state.deleting = null; render(); }, { kind: 'quiet' })));
  }
  return h('li', {}, h('button', { type: 'button', ...current(open), onClick: () => openOrder(o.id).catch(() => {}) },
    picture(coverOf(o.spec).image, '', 120),
    h('span', { class: 'side-order' }, h('span', {}, titleOf(o.spec)), h('span', { class: 'small' }, h('span', { class: `status ${kind}` }, text), o.spec.maxPriceHbar === null ? ', any price' : `, up to ${hbar(o.spec.maxPriceHbar)}`))),
    iconButton('trash', `Delete ${titleOf(o.spec)}`, () => { state.deleting = o.id; render(); }));
}

export const orderNav = () =>
  state.orders.length > 0 && h('nav', { class: 'side-orders', 'aria-label': 'Your orders', 'data-keep-scroll': 'orders' }, h('ul', {}, state.orders.map(orderItem)));

const when = (iso) => {
  const d = new Date(iso);
  const today = new Date().toDateString() === d.toDateString();
  return today ? d.toLocaleTimeString('en', { hour: '2-digit', minute: '2-digit', hour12: false }) : d.toLocaleDateString('en', { day: 'numeric', month: 'short' });
};

function chatItem(c) {
  const open = state.view === 'chat' && state.composer.chatId === c.id;
  if (state.deletingChat === c.id) {
    return h('li', { class: 'deleting' }, h('p', {}, 'Delete this chat?'),
      h('div', { class: 'row' }, button('Delete', () => deleteChat(c.id), { kind: 'stop', name: 'delete-chat' }), button('Keep', () => { state.deletingChat = null; render(); }, { kind: 'quiet' })));
  }
  if (state.renamingChat === c.id) {
    // The page redraws while the person types, so the words live in the state, and the
    // name is chosen only the first time the field appears.
    const first = state.renameText === null;
    if (first) state.renameText = c.title;
    const input = h('input', { class: 'side-rename', value: state.renameText, 'aria-label': 'Name of this chat', maxLength: 80,
      onInput: (e) => { state.renameText = e.target.value; },
      onKeydown: (e) => { if (e.key === 'Enter') { e.preventDefault(); done(state.renameText); } if (e.key === 'Escape') done(null); },
      onBlur: (e) => { if (e.target.isConnected) done(state.renameText); } });
    const done = (title) => { state.renameText = null; renameChat(c.id, title); };
    requestAnimationFrame(() => { input.focus(); if (first) input.select(); else input.setSelectionRange(input.value.length, input.value.length); });
    return h('li', {}, input);
  }
  return h('li', {}, h('button', { type: 'button', class: `side-chat${open ? ' selected' : ''}`, 'aria-current': open ? 'page' : null, title: 'Double-click to rename',
    onClick: () => openChat(c.id), onDblclick: () => { state.renamingChat = c.id; render(); } },
    h('span', { class: 'side-chat-title' }, c.title), h('span', { class: 'small' }, when(c.updatedAt))),
    iconButton('trash', `Delete ${c.title}`, () => { state.deletingChat = c.id; render(); }));
}

const LIVE = ['active', 'paused'];

/** A finished order in a few words: what it got, never the bare word "Completed". */
function finishedText(o) {
  const got = (o.bought ?? 0) + (o.spec.alreadyBought ?? 0);
  if (!got) return o.status === 'cancelled' ? 'Cancelled, none bought' : 'None bought';
  return o.spentHbar ? `${got} bought · ${hbar(o.spentHbar)}` : `${got} bought`;
}

function finishedItem(o) {
  if (state.deleting === o.id) return orderItem(o);
  const open = state.view === 'order' && state.detail?.order.id === o.id;
  return h('li', {}, h('button', { type: 'button', ...current(open), class: `side-done${open ? ' selected' : ''}`, onClick: () => openOrder(o.id).catch(() => {}) },
    picture(coverOf(o.spec).image, '', 80),
    h('span', { class: 'side-chat-title' }, titleOf(o.spec)), h('span', { class: 'small' }, finishedText(o))),
    iconButton('trash', `Delete ${titleOf(o.spec)}`, () => { state.deleting = o.id; render(); }));
}

/**
 * What is working now comes first, then the chats, and the finished orders stay folded away
 * at the end: they are history, and each one still opens from its own chat.
 */
function sideLists() {
  const live = state.orders.filter((o) => LIVE.includes(o.status));
  const done = state.orders.filter((o) => !LIVE.includes(o.status));
  const open = state.showFinished || (state.view === 'order' && done.some((o) => o.id === state.detail?.order.id));
  return (state.orders.length > 0 || state.chats.length > 0) && h('nav', { class: 'side-orders', 'aria-label': 'Your chats and orders', 'data-keep-scroll': 'orders' },
    live.length > 0 && [h('p', { class: 'side-label small' }, 'Working now'), h('ul', {}, live.map(orderItem))],
    state.chats.length > 0 && [h('p', { class: 'side-label small' }, 'Chats'), h('ul', {}, state.chats.map(chatItem))],
    done.length > 0 && [
      h('button', { type: 'button', class: `side-fold${open ? ' open' : ''}`, 'aria-expanded': String(open), onClick: () => { state.showFinished = !open; render(); } },
        h('span', {}, 'Finished orders'), h('span', { class: 'small' }, String(done.length)), icon('chevron', 14)),
      open && h('ul', {}, done.map(finishedItem))]);
}

/** The agent's own HBAR, always in sight: it pays each purchase and gets it back from the allowance. */
function agentLine() {
  const value = state.me?.agentHbar;
  if (!Number.isFinite(value)) return null;
  return h('a', { class: 'side-agent', href: explorer('account', state.settings.agentAccountId), target: '_blank', rel: 'noopener', title: 'The agent pays each purchase with its own HBAR and takes it back through your allowance' },
    h('span', {}, 'Agent wallet'), h('span', { class: 'small' }, hbar(value)));
}

/** How much of today's AI the person has used, filling as they chat and as orders study. */
function aiLine() {
  const share = state.me?.aiShare;
  if (!Number.isFinite(share)) return null;
  return h('div', { class: `side-ai${share >= 90 ? ' near' : ''}`, title: 'Your share of the AI for today. It starts again at 00:00 UTC' },
    h('span', { class: 'side-ai-text' }, h('span', {}, 'AI used today'), h('span', { class: 'small' }, `${share}%`)),
    h('span', { class: 'side-ai-bar', role: 'progressbar', 'aria-label': 'AI used today', 'aria-valuenow': share, 'aria-valuemin': 0, 'aria-valuemax': 100 },
      h('span', { style: `width:${Math.max(share, 1)}%` })));
}

const stopButton = () =>
  state.me.stopped ? button('Start again', startAgain, { kind: 'primary', name: 'start', iconName: 'play' }) : button('Stop everything', stopEverything, { kind: 'stop', name: 'stop', iconName: 'stop' });

export function sidebar() {
  const { view } = state;
  const chatting = view === 'chat' && state.composer.conversation.length > 0;
  return h('aside', { class: 'side' },
    h('div', { class: 'side-top' }, brand(), state.settings.dryRun && h('span', { class: 'small' }, 'Simulation')),
    h('button', { type: 'button', class: 'watch-card', 'data-pulse': pulse()[0], ...(view === 'live' ? { 'aria-current': 'page' } : {}), onClick: () => go('live') },
      h('span', { class: 'watch-line' }, h('span', { class: 'pulse-dot' }), h('span', { 'data-pulse-text': '' })),
      dayBars(state.watch.hours, { labels: false }),
      h('span', { class: 'small' }, h('span', { 'data-count': 'checks' }), ' checks in 24 hours')),
    h('button', { type: 'button', class: `side-new ${view === 'chat' && !state.composer.chatId ? 'selected' : ''}`, onClick: () => (chatting || view !== 'chat' ? (chatting && view === 'chat' ? newChat() : go('chat')) : go('chat')) },
      icon('chat'), view !== 'chat' && state.composer.conversation.length ? 'Back to the chat' : 'New chat'),
    sideLists(),
    h('div', { class: 'side-end' },
      agentLine(),
      aiLine(),
      h('button', { type: 'button', ...current(view === 'nfts'), onClick: () => go('nfts') }, icon('image'), h('span', { class: 'side-end-text' }, 'Your NFTs')),
      h('div', { class: 'side-wallet' },
        h('button', { type: 'button', ...current(view === 'account'), title: walletLine(), onClick: () => go('account') }, icon('wallet'), h('span', { class: 'side-end-text' }, 'Wallet'), h('span', { class: 'small side-end-meta' }, walletShort())),
        iconButton('x', 'Disconnect wallet', signOut)),
      stopButton()));
}

/** On a phone: a thin bar above and the sections below. */
export const phoneTop = () => h('header', { class: 'phone-top' }, brand(), state.settings.dryRun && h('span', { class: 'small' }, 'Simulation'),
  Number.isFinite(state.me?.agentHbar) && h('span', { class: 'small phone-agent' }, `Agent ${hbar(state.me.agentHbar)}`), stopButton());

export function phoneTabs() {
  const tab = (view, iconName, text, onClick = () => go(view)) => h('button', { type: 'button', ...current(state.view === view), onClick }, icon(iconName), text);
  const first = state.detail?.order.id ?? state.orders[0]?.id;
  return h('nav', { class: 'phone-tabs', 'aria-label': 'Sections' },
    tab('chat', 'chat', 'Chat'),
    tab('live', 'pulse', 'Live'),
    first && tab('order', 'target', 'Orders', () => openOrder(first).catch(() => {})),
    tab('nfts', 'image', 'NFTs'),
    tab('account', 'wallet', 'Wallet'));
}
