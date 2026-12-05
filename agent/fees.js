// Each new chat costs a small fee, taken once through the person's allowance and paid to
// the agent, only to cover what it spends running (the AI and the Hedera fees). A chat
// where something was done closes, so the next thing starts a new chat.

import { hbarToTinybar } from './hbar.js';

export class FeeError extends Error {
  constructor(message, status = 402) {
    super(message);
    this.status = status;
    this.shown = true;
  }
}

export const FEE_MEMO = 'Sharkly chat fee: running costs';

export function createChatFees({ db, chain, mirror, audit, config, now = Date.now }) {
  const feeHbar = Number(config.chatFeeHbar ?? 0);
  const busy = new Set();
  const rowOf = (accountId, chatId) => db.get('SELECT * FROM chat_fees WHERE chat_id = ? AND account_id = ?', chatId, accountId);

  /**
   * Called before Sharkly reads a message. The first message of a chat pays the fee; later
   * ones do not. A closed chat takes no more messages. Returns the HBAR charged now, or 0.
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
      const priceTinybar = hbarToTinybar(feeHbar);
      const { usable } = await mirror.getAllowance(accountId, config.agentAccountId).catch(() => ({ usable: 0 }));
      if (usable < priceTinybar) {
        throw new FeeError(`Each new chat takes ${feeHbar} HBAR from your spending limit, only to pay what the agent spends running it. Set a spending limit in Wallet first.`);
      }
      const { txId, submit } = await chain.preparePull({ user: accountId, priceTinybar, memo: FEE_MEMO });
      // Saved before sending, so an answer that never comes is never charged twice.
      db.insert('chat_fees', { chat_id: chatId, account_id: accountId, tx: txId, state: 'sending', created_at: at });
      const outcome = await submit();
      if (outcome !== null && outcome !== 'SUCCESS') {
        db.run('DELETE FROM chat_fees WHERE chat_id = ?', chatId);
        throw new FeeError(`Hedera answered ${outcome}, so nothing was charged. Try again in a moment.`, 502);
      }
      db.run('UPDATE chat_fees SET state = ? WHERE chat_id = ?', outcome === 'SUCCESS' ? 'paid' : 'unknown', chatId);
      audit.record({ accountId, type: 'chat_fee', data: { chatId, hbar: feeHbar, tx: txId } });
      return feeHbar;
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

  const closed = (accountId, chatId) => Boolean(rowOf(accountId, chatId)?.closed);

  return { feeHbar, charge, close, closed };
}
