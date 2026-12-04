import test from 'node:test';
import assert from 'node:assert/strict';
import { Transaction } from '@hiero-ledger/sdk';
import { allowanceTransaction } from '../src/allowance.js';

for (const hbar of [10, 0]) {
  test(`an allowance of ${hbar} HBAR reaches the wallet complete`, () => {
    const tx = allowanceTransaction({ owner: '0.0.1001', spender: '0.0.2002', hbar });
    // The wallet signer rebuilds it from bytes, sends it as base64 and the wallet reads it again.
    const sent = Buffer.from(Transaction.fromBytes(tx.toBytes()).toBytes()).toString('base64');
    const received = Transaction.fromBytes(Buffer.from(sent, 'base64'));
    const [approval] = received.hbarApprovals;
    assert.equal(approval.ownerAccountId.toString(), '0.0.1001');
    assert.equal(approval.spenderAccountId.toString(), '0.0.2002');
    assert.equal(approval.amount.toBigNumber().toNumber(), hbar);
    assert.equal(received.transactionId.accountId.toString(), '0.0.1001');
    assert.equal(received.nodeAccountIds.length, 1);
  });
}
