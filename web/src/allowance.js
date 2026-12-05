// The one transaction users sign. It lives apart from the wallet code so that it
// can be tested without a wallet.

import {
  AccountAllowanceApproveTransaction, AccountId, Hbar, NftId, ScheduleCreateTransaction, Timestamp, TokenAirdropTransaction,
  TokenAssociateTransaction, TokenId, TransactionId, TransferTransaction,
} from '@hiero-ledger/sdk';

/** Days until the limit ends by itself. Hedera keeps a scheduled transaction for 62 days at most. */
export const END_DAYS = 30;

// Wallets keep their own list of nodes and refuse a transaction for one they do not
// have (HashPack refused 0.0.6), so it goes to 0.0.3, the one every wallet and network has.
const anyNode = () => new AccountId(3);

/** Sets the allowance to exactly this amount, ready for the wallet to sign. */
export function allowanceTransaction({ owner, spender, hbar }) {
  return (
    new AccountAllowanceApproveTransaction()
      .approveHbarAllowance(owner, spender, new Hbar(hbar))
      .setTransactionId(TransactionId.generate(owner))
      // A wallet signer has no network client, so the node must be chosen here.
      .setNodeAccountIds([anyNode()])
      .freeze()
  );
}

/** A plain HBAR payment from the wallet, such as the fee of a new chat. */
export function paymentTransaction({ owner, to, hbar, memo }) {
  return new TransferTransaction()
    .addHbarTransfer(owner, new Hbar(-hbar))
    .addHbarTransfer(to, new Hbar(hbar))
    .setTransactionMemo(memo)
    .setTransactionId(TransactionId.generate(owner))
    .setNodeAccountIds([anyNode()])
    .freeze();
}

/** Hedera moves at most 10 NFTs in one transaction. */
export const NFTS_PER_SEND = 10;

/**
 * Sends NFTs from the wallet: a plain transfer, an airdrop the receiver accepts when they
 * cannot hold it yet, or a transfer Hedera runs by itself on a date (only transfers can be scheduled).
 */
export function sendTransaction({ owner, items, how, at, memo = '' }) {
  const body = how === 'airdrop' ? new TokenAirdropTransaction() : new TransferTransaction();
  for (const { token, serial, to } of items.slice(0, NFTS_PER_SEND)) body.addNftTransfer(new NftId(TokenId.fromString(token), serial), owner, to);
  if (memo) body.setTransactionMemo(memo);
  const tx = how === 'scheduled'
    ? new ScheduleCreateTransaction()
      .setScheduledTransaction(body)
      // Signing several batches takes time, so a date that has just passed moves a minute ahead.
      .setExpirationTime(Timestamp.fromDate(new Date(Math.max(at, Date.now() + 60_000))))
      .setWaitForExpiry(true)
      .setScheduleMemo(memo || 'Sharkly: NFTs sent on the date you chose')
    : body;
  return tx.setTransactionId(TransactionId.generate(owner)).setNodeAccountIds([anyNode()]).freeze();
}

/** Lets the wallet hold NFTs of a collection, which Hedera asks before it can receive one. */
export function associateTransaction({ owner, token }) {
  return new TokenAssociateTransaction()
    .setAccountId(owner)
    .setTokenIds([token])
    .setTransactionId(TransactionId.generate(owner))
    .setNodeAccountIds([anyNode()])
    .freeze();
}

/**
 * Lets the SentX market move any NFT of one collection when someone buys it, as SentX
 * itself asks when listing from its website. One signature instead of one per NFT.
 */
export function collectionTransaction({ owner, token, market }) {
  return new AccountAllowanceApproveTransaction()
    .approveTokenNftAllowanceAllSerials(token, owner, market)
    .setTransactionId(TransactionId.generate(owner))
    .setNodeAccountIds([anyNode()])
    .freeze();
}

/**
 * Asks Hedera to set the allowance to zero on a date. The wallet signs it now,
 * and the network runs it by itself on that date, with no help from Sharkly.
 */
export function endTransaction({ owner, spender, at }) {
  return (
    new ScheduleCreateTransaction()
      .setScheduledTransaction(new AccountAllowanceApproveTransaction().approveHbarAllowance(owner, spender, new Hbar(0)))
      .setExpirationTime(Timestamp.fromDate(at))
      .setWaitForExpiry(true)
      .setScheduleMemo('Sharkly: your HBAR limit ends today')
      .setTransactionId(TransactionId.generate(owner))
      .setNodeAccountIds([anyNode()])
      .freeze()
  );
}
