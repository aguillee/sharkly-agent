// Each new chat costs a small fee, a plain transfer the person signs once in their wallet,
// paid to the agent only to cover what it spends running (the AI and the Hedera fees). It
// never touches the spending limit. A chat where something was done closes, so the next
// thing starts a new chat.

import { hbarToTinybar } from './hbar.js';

export class FeeError extends Error {
  constructor(message, status = 402, code = null) {
    super(message);
    this.status = status;
    this.shown = true;
    if (code) this.code = code;
  }
}

export const FEE_MEMO = 'Sharkly chat fee: running costs';

export function createChatFees({ db, chain, mirror, audit, config, now = Date.now, wait = (ms) => new Promise((r) => setTimeout(r, ms)) }) {
  const feeHbar = Number(config.chatFeeHbar ?? 0);
  const busy = new Set();
  const rowOf = (accountId, chatId) => db.get('SELECT * FROM chat_fees WHERE chat_id = ? AND account_id = ?', chatId, accountId);

  /**
   * Called before Sharkly reads a message. A chat whose fee is not paid yet asks the wallet
   * for it; later messages pass. A closed chat takes no more messages.
   */
  async function charge(accountId, chatId) {
    if (!/^[0-9a-f-]{36}$/.test(String(chatId ?? ''))) throw new FeeError('That chat is not valid.', 400);
    const row = rowOf(accountId, chatId);
    if (row?.closed) throw new FeeError('This chat is finished. Start a new chat to keep going.', 409);
    if (row || feeHbar <= 0) return 0;
    if (busy.has(chatId)) throw new FeeError('Sharkly is already reading your first message.', 409);
    busy.add(chatId);
    try {
      const at = now();
      if (chain.simulated) {
        db.insert('chat_fees', { chat_id: chatId, account_id: accountId, tx: null, state: 'simulated', created_at: at });
        return 0;
      }
      // Always a plain transfer the person signs in their wallet: the fee never touches the spending limit.
      throw new FeeError(`Sign ${feeHbar} HBAR in your wallet to start this chat. It only pays what the agent spends running it.`, 402, 'pay_in_wallet');
    } finally {
      busy.delete(chatId);
    }
  }

  /** After something in the chat went through: it stays to read, and takes no more messages. */
  function close(accountId, chatId) {
    if (!/^[0-9a-f-]{36}$/.test(String(chatId ?? ''))) throw new FeeError('That chat is not valid.', 400);
    if (rowOf(accountId, chatId)) db.run('UPDATE chat_fees SET closed = 1 WHERE chat_id = ?', chatId);
    else db.insert('chat_fees', { chat_id: chatId, account_id: accountId, tx: null, state: 'free', created_at: now(), closed: 1 });
    return { closed: true };
  }

  /**
   * The person paid the fee as a plain transfer from their wallet. Counted once Hedera shows
   * it went through, from their account, to the agent, for at least the fee.
   */
  async function payInWallet(accountId, chatId, txId) {
    if (!/^[0-9a-f-]{36}$/.test(String(chatId ?? ''))) throw new FeeError('That chat is not valid.', 400);
    if (!/^0\.0\.\d+@\d+\.\d+$/.test(txId) || !txId.startsWith(`${accountId}@`)) throw new FeeError('That payment is not from your wallet.', 400);
    if (db.get('SELECT 1 FROM chat_fees WHERE tx = ?', txId)) throw new FeeError('That payment already started a chat.', 409);
    if (rowOf(accountId, chatId)) return { paid: true };
    let seen = null;
    for (let i = 0; i < 15 && !seen; i++) {
      seen = await mirror.getHbarTransfers(txId).catch(() => null);
      if (!seen) await wait(2000);
    }
    if (!seen) throw new FeeError('Hedera has not shown the payment yet. Try again in a minute.', 502);
    const toAgent = seen.transfers.filter((t) => t.account === config.agentAccountId).reduce((sum, t) => sum + t.amount, 0);
    if (seen.result !== 'SUCCESS' || toAgent < hbarToTinybar(feeHbar)) throw new FeeError('That payment did not reach the agent, so the chat did not start.', 400);
    db.insert('chat_fees', { chat_id: chatId, account_id: accountId, tx: txId, state: 'paid_wallet', created_at: now() });
    audit.record({ accountId, type: 'chat_fee', data: { chatId, hbar: feeHbar, tx: txId, how: 'wallet' } });
    return { paid: true };
  }

  const closed = (accountId, chatId) => Boolean(rowOf(accountId, chatId)?.closed);

  return { feeHbar, charge, payInWallet, close, closed };
}
