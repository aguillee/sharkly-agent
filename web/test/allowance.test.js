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

test('the end of the limit is a schedule that sets it to zero on its date', async () => {
  const { endTransaction } = await import('../src/allowance.js');
  const { proto } = await import('@hiero-ledger/proto');
  const at = new Date('2027-01-04T12:00:00Z');
  const tx = endTransaction({ owner: '0.0.1001', spender: '0.0.2002', at });
  const [signed] = proto.TransactionList.decode(tx.toBytes()).transactionList;
  const body = proto.TransactionBody.decode(proto.SignedTransaction.decode(signed.signedTransactionBytes).bodyBytes);
  const { scheduleCreate } = body;
  assert.equal(scheduleCreate.waitForExpiry, true);
  assert.equal(Number(scheduleCreate.expirationTime.seconds), at.getTime() / 1000);
  const [approval] = scheduleCreate.scheduledTransactionBody.cryptoApproveAllowance.cryptoAllowances;
  assert.equal(Number(approval.spender.accountNum), 2002);
  assert.equal(Number(approval.owner.accountNum), 1001);
  assert.equal(Number(approval.amount), 0);
  assert.equal(Number(body.transactionID.accountID.accountNum), 1001);
});
