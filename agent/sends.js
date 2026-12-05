// Sending NFTs from the person's own wallet to another account. Sharkly never holds them:
// it checks what is asked, the wallet builds and signs the transaction, and Sharkly writes
// down what Hedera says happened.
//
// Three ways, all from the Token Service:
//   transfer   an NFT transfer, when the receiver can take it now (associated or a free slot)
//   airdrop    TokenAirdropTransaction: the receiver accepts it in their wallet if they cannot take it now
//   scheduled  a transfer inside ScheduleCreateTransaction that Hedera runs on a date, up to 62 days ahead

import { collectionProblems } from './collection-rules.js';

export const MAX_SENDS = 50;
/** Hedera keeps a scheduled transaction for 62 days at most; a day less leaves room for the clock. */
export const MAX_SCHEDULE_DAYS = 61;
const DAY_MS = 86_400_000;
const ACCOUNT = /^0\.0\.\d+$/;
const TX_ID = /^0\.0\.\d+@\d+\.\d+$/;

/**
 * A moment written by the model. It must carry its offset (Z or +01:00): without one the server
 * would read it in its own time zone. Returns NaN when it cannot be trusted.
 */
export function parseInstant(text) {
  return /(Z|[+-]\d{2}:?\d{2})$/.test(String(text ?? '').trim()) ? Date.parse(text) : NaN;
}

/** Hedera takes a memo of 100 bytes at most, so a longer one is cut on a whole character. */
export function memoOf(text) {
  let memo = String(text ?? '').replace(/\s+/g, ' ').trim();
  while (new TextEncoder().encode(memo).length > 100) memo = memo.slice(0, -1);
  return memo;
}

export class SendError extends Error {
  constructor(message, status = 400) {
    super(message);
    this.status = status;
  }
}

/**
 * Turns what the model understood into cards the person can sign: only NFTs in their wallet,
 * a receiver that exists, and the way that will really work. A card that cannot work says why.
 */
export async function planSends({ mirror, owned, accountId, wanted, now = Date.now() }) {
  const sends = [];
  const receivers = new Map();
  const tokens = new Map();
  for (const w of wanted.slice(0, MAX_SENDS)) {
    if (sends.some((s) => s.token === w.token && s.serial === w.serial)) continue;
    const nft = owned.find((n) => n.token === w.token && n.serial === w.serial);
    if (!nft) continue;
    const to = String(w.to ?? '').trim();
    const card = { token: nft.token, serial: nft.serial, collection: nft.collection, name: nft.name, image: nft.image, to, at: null, how: 'transfer', memo: memoOf(w.memo), problem: null };
    sends.push(card);
    if (!ACCOUNT.test(to)) { card.problem = 'not_an_account'; continue; }
    if (to === accountId) { card.problem = 'same_wallet'; continue; }
    if (nft.listed) card.listed = true;

    if (!receivers.has(to)) receivers.set(to, await mirror.getAccount(to).catch(() => null));
    const receiver = receivers.get(to);
    if (!receiver || receiver.deleted) { card.problem = 'no_such_account'; continue; }

    if (!tokens.has(nft.token)) tokens.set(nft.token, await mirror.getToken(nft.token).catch(() => null));
    // A fallback royalty is charged to whoever receives an NFT with no sale, and only an
    // airdrop lets the sender pay it, so those go as an airdrop.
    const fallback = collectionProblems(tokens.get(nft.token)).includes('fallback_fee');
    const ready = await mirror.canReceive(to, nft.token).catch(() => false);
    card.receiverReady = ready;
    card.fallbackFee = fallback;

    if (w.at) {
      const at = parseInstant(w.at);
      if (!Number.isFinite(at)) { card.problem = 'bad_date'; continue; }
      if (at < now - 60_000) { card.problem = 'in_the_past'; continue; }
      // Within a minute is simply now; anything later is scheduled, even a few minutes ahead.
      if (at <= now + 60_000) card.at = null;
      else if (at > now + MAX_SCHEDULE_DAYS * DAY_MS) { card.problem = 'too_far'; continue; }
      else card.at = at;
    }
    if (card.at) {
      // Only a transfer can be scheduled on Hedera, and it has to work on that day by itself.
      if (fallback) { card.problem = 'schedule_fallback'; continue; }
      if (!ready) { card.problem = 'schedule_not_associated'; continue; }
      card.how = 'scheduled';
    } else {
      card.how = w.how === 'airdrop' || !ready || fallback ? 'airdrop' : 'transfer';
    }
  }
  for (const card of sends) if (card.problem) card.problemText = SEND_PROBLEMS[card.problem];
  return sends;
}

/** Why a card cannot be sent, for the person. */
export const SEND_PROBLEMS = {
  not_an_account: 'That is not a Hedera account. It looks like 0.0.12345.',
  same_wallet: 'That is your own wallet.',
  no_such_account: 'That account does not exist on Hedera.',
  bad_date: 'That date is not valid.',
  in_the_past: 'That time has already passed. Say when to send it, or send it now.',
  too_far: `Hedera keeps a scheduled send for ${MAX_SCHEDULE_DAYS} days at most.`,
  schedule_fallback: 'This collection charges a royalty to whoever receives it without a sale, so it can only be sent now, as an airdrop.',
  schedule_not_associated: 'That wallet is not associated with this collection, and a scheduled send would fail. It can go now as an airdrop they accept.',
};

export function createSends({ mirror, audit, wait = (ms) => new Promise((r) => setTimeout(r, ms)) }) {
  /**
   * The wallet sent it. Writes it down once Hedera shows the result, so the history only
   * holds what really happened.
   */
  async function record(accountId, { txId, how, items, at, scheduleId, memo }) {
    if (!TX_ID.test(String(txId ?? '')) || !txId.startsWith(`${accountId}@`)) throw new SendError('That transaction is not from your wallet.');
    if (!['transfer', 'airdrop', 'scheduled'].includes(how)) throw new SendError('Unknown way to send.');
    const list = (Array.isArray(items) ? items : []).slice(0, 10).filter((x) => ACCOUNT.test(x?.token) && Number.isInteger(x?.serial) && ACCOUNT.test(x?.to));
    if (!list.length) throw new SendError('Nothing to write down.');
    let result = null;
    for (let i = 0; i < 15 && result === null; i++) {
      result = await mirror.getTransactionResult(txId).catch(() => null);
      if (result === null) await wait(2000);
    }
    if (result === null) throw new SendError('Hedera has not shown it yet. Look in your wallet in a minute.', 502);
    if (result !== 'SUCCESS') throw new SendError(`Hedera answered ${result}. Nothing was sent.`, 502);
    const type = how === 'scheduled' ? 'nft_send_scheduled' : how === 'airdrop' ? 'nft_airdropped' : 'nft_sent';
    for (const { token, serial, to } of list) {
      audit.record({ accountId, type, data: { token, serial, to, tx: txId, ...(memo ? { memo: memoOf(memo) } : {}), ...(how === 'scheduled' ? { at, scheduleId: scheduleId ?? null } : {}) } });
    }
    return { done: true, tx: txId };
  }

  return { record };
}
