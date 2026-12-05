// The one transaction users sign. It lives apart from the wallet code so that it
// can be tested without a wallet.

import { AccountAllowanceApproveTransaction, AccountId, Hbar, ScheduleCreateTransaction, Timestamp, TransactionId } from '@hiero-ledger/sdk';

/** Days until the limit ends by itself. Hedera keeps a scheduled transaction for 62 days at most. */
export const END_DAYS = 30;

// Council nodes 0.0.3 to 0.0.10 exist on mainnet. Testnet has 0.0.3 to 0.0.9.
const anyNode = () => new AccountId(3 + Math.floor(Math.random() * 7));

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
