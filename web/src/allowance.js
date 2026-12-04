// The one transaction users sign. It lives apart from the wallet code so that it
// can be tested without a wallet.

import { AccountAllowanceApproveTransaction, AccountId, Hbar, TransactionId } from '@hiero-ledger/sdk';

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
