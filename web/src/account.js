import { checkHistory, setAllowance, setEnd, signOut, startAgain, stopEverything } from './actions.js';
import { render, state } from './store.js';
import { button, explorer, foldable, h, hbar, link, notice } from './ui.js';

/** HBAR in the user's wallet, read from the mirror node, or null when Hedera is not answering. */
export const balanceHbar = () => state.me.allowance?.balanceHbar ?? null;

/** What is left to spend, in a few words. */
export function limitText() {
  if (state.settings.dryRun) return 'Simulation';
  const { allowance } = state.me;
  if (!allowance) return 'Not available';
  return allowance.remainingHbar > 1e9 ? 'No limit' : hbar(allowance.remainingHbar);
}

function limitSection() {
  const { allowance } = state.me;
  // A real permission has no place in a simulation, so do not offer to sign one.
  if (state.settings.dryRun) {
    return h('section', {}, h('div', {}, h('h2', {}, 'Spending limit'), h('p', { class: 'small' }, 'This is a simulation on the live market. No money moves and there is nothing to sign.')));
  }
  const remaining = allowance?.remainingHbar ?? 0;
  const editing = state.editLimit || (allowance && remaining === 0);
  const input = h('input', { id: 'amount', type: 'number', min: '1', step: '1', 'aria-label': 'New limit in HBAR', value: String(remaining > 0 && remaining < 1e6 ? Math.ceil(remaining) : state.settings.limits.perPurchaseHbar ?? 100), inputMode: 'numeric' });
  const submit = (e) => {
    e.preventDefault();
    const amount = Number(input.value);
    if (amount > 0 && Number.isFinite(amount)) setAllowance(amount);
  };
  return h('section', {},
    h('div', {}, h('h2', {}, 'Spending limit'), h('p', { class: 'small' }, 'The most Sharkly may take from your wallet, for all your orders together. You sign it once, Hedera enforces it and it goes down with each purchase.')),
    h('div', {},
      h('p', { class: 'figure' }, limitText()),
      !allowance && h('p', { class: 'small' }, 'Hedera is not answering right now. Your limit has not changed.'),
      allowance && allowance.usableHbar < remaining && h('p', { class: 'small' }, `Your balance covers ${hbar(allowance.usableHbar)} of it`),
      remaining > 0 && endLine(allowance),
      editing
        ? h('form', { class: 'row', onSubmit: submit }, input,
            button('Sign in wallet', null, { type: 'submit', kind: 'primary', name: 'allowance' }),
            remaining > 0 && button('Close', () => { state.editLimit = false; render(); }, { kind: 'quiet' }))
        : allowance && h('div', { class: 'row' },
            button('Change', () => { state.editLimit = true; render(); document.getElementById('amount')?.select(); }),
            button('Revoke', () => setAllowance(0), { kind: 'quiet', name: 'allowance' }))));
}

/** When Hedera will set the limit to zero by itself, from a transaction scheduled on the network. */
function endLine(allowance) {
  if (allowance.endsAt) {
    const day = new Date(allowance.endsAt).toLocaleDateString('en', { day: 'numeric', month: 'long', year: 'numeric' });
    return h('p', { class: 'small' }, 'Hedera ends it by itself on ', link(explorer('schedule', allowance.endSchedule), day));
  }
  return h('p', { class: 'small' }, 'It has no end date. ',
    button('End it in 30 days', setEnd, { kind: 'quiet inline-button', name: 'end' }));
}

function recordSection() {
  const { topicId } = state.me;
  const published = topicId && topicId !== 'dry-run';
  return h('section', {},
    h('div', {}, h('h2', {}, 'Your record on Hedera'), h('p', { class: 'small' }, 'Everything Sharkly does with your money is also written on Hedera. Nobody can change it afterwards, and it is encrypted, so other people cannot see what you buy or what you pay. You do not need to do anything.')),
    h('div', {},
      h('p', { class: 'figure' }, published ? link(explorer('topic', topicId), topicId) : 'Empty'),
      !published && h('p', { class: 'small' }, state.settings.dryRun ? 'A simulation writes nothing on Hedera' : 'It starts with your first order'),
      published && [
        h('div', { class: 'row' }, button('Check that nothing changed', checkHistory, { name: 'verify' })),
        foldable('developers', 'For developers', [
          h('p', { class: 'small' }, 'This file decrypts the record with the script of the repository, without using Sharkly. It cannot move funds.'),
          h('a', { class: 'button quiet inline-button', href: '/api/audit/key', download: '' }, 'Download the file')]),
      ]));
}

/** The connected wallet and its HBAR, straight from the mirror node. */
function walletSection() {
  const { me, settings } = state;
  const balance = balanceHbar();
  return h('section', {},
        h('div', {}, h('h2', {}, 'Your wallet'), h('p', { class: 'small' }, settings.limits.perPurchaseHbar ? `Read from Hedera each time you open Sharkly. Limits of this beta: ${hbar(settings.limits.perPurchaseHbar)} per purchase${settings.limits.perDayHbar ? ` and ${hbar(settings.limits.perDayHbar)} a day` : ''}.` : 'Read from Hedera each time you open Sharkly.')),
        h('div', {},
          h('p', { class: 'figure' }, balance === null ? 'Not available' : hbar(balance)),
          h('p', { class: 'small' }, link(explorer('account', me.accountId), me.accountId)),
          h('div', { class: 'row' }, button('Sign out', signOut))));
}

export function accountView() {
  const { me } = state;
  return h('main', { class: 'page narrow' },
    h('header', { class: 'page-head' }, h('h1', {}, 'Wallet and limit')),
    notice(),
    h('div', { class: 'settings' },
      walletSection(),
      limitSection(),
      recordSection(),
      h('section', {},
        h('div', {}, h('h2', {}, 'Emergency stop'), h('p', { class: 'small' }, 'Stops every order at once. Nothing is bought until you start it again.')),
        h('div', {}, me.stopped ? button('Start again', startAgain, { kind: 'primary', name: 'start' }) : button('Stop everything', stopEverything, { kind: 'danger', name: 'stop' })))),
  );
}
