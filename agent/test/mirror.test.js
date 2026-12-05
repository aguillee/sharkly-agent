import test from 'node:test';
import assert from 'node:assert/strict';
import { AccountAllowanceApproveTransaction, AccountId, Hbar, ScheduleCreateTransaction, Timestamp, TransactionId } from '@hiero-ledger/sdk';
import { proto } from '@hiero-ledger/proto';
import { createMirror, endsAllowance } from '../mirror.js';

const OWNER = '0.0.1001';
const AGENT = '0.0.2002';

/** The scheduled body exactly as the mirror node returns it, in base64. */
function scheduledBody(hbar, spender = AGENT) {
  const tx = new ScheduleCreateTransaction()
    .setScheduledTransaction(new AccountAllowanceApproveTransaction().approveHbarAllowance(OWNER, spender, new Hbar(hbar)))
    .setExpirationTime(Timestamp.fromDate(new Date(Date.now() + 864e5)))
    .setWaitForExpiry(true)
    .setTransactionId(TransactionId.generate(OWNER))
    .setNodeAccountIds([new AccountId(3)])
    .freeze();
  const [signed] = proto.TransactionList.decode(tx.toBytes()).transactionList;
  const body = proto.TransactionBody.decode(proto.SignedTransaction.decode(signed.signedTransactionBytes).bodyBytes);
  return Buffer.from(proto.SchedulableTransactionBody.encode(body.scheduleCreate.scheduledTransactionBody).finish()).toString('base64');
}

test('only a schedule that sets this allowance to zero counts as its end', () => {
  assert.equal(endsAllowance(scheduledBody(0), OWNER, AGENT), true);
  assert.equal(endsAllowance(scheduledBody(5), OWNER, AGENT), false);
  assert.equal(endsAllowance(scheduledBody(0, '0.0.3003'), OWNER, AGENT), false);
  assert.equal(endsAllowance(scheduledBody(0), '0.0.9999', AGENT), false);
  assert.equal(endsAllowance('not a body', OWNER, AGENT), false);
});

test('the end of the limit is the earliest schedule still waiting', async () => {
  const now = 1_800_000_000_000;
  const at = (days) => String(now / 1000 + days * 86_400);
  const schedules = [
    { schedule_id: '0.0.10', transaction_body: scheduledBody(0), wait_for_expiry: true, expiration_time: at(20), deleted: false, executed_timestamp: null },
    { schedule_id: '0.0.11', transaction_body: scheduledBody(0), wait_for_expiry: true, expiration_time: at(5), deleted: false, executed_timestamp: null },
    { schedule_id: '0.0.12', transaction_body: scheduledBody(0), wait_for_expiry: true, expiration_time: at(1), deleted: true, executed_timestamp: null },
    { schedule_id: '0.0.13', transaction_body: scheduledBody(0), wait_for_expiry: true, expiration_time: at(-1), deleted: false, executed_timestamp: at(-1) },
    { schedule_id: '0.0.14', transaction_body: scheduledBody(7), wait_for_expiry: true, expiration_time: at(2), deleted: false, executed_timestamp: null },
  ];
  let asked;
  const fetchImpl = async (url) => ((asked = url), { ok: true, status: 200, json: async () => ({ schedules }) });
  const mirror = createMirror({ baseUrl: 'https://mirror', fetchImpl });
  assert.deepEqual(await mirror.getAllowanceEnd(OWNER, AGENT, now), { scheduleId: '0.0.11', at: now + 5 * 86_400_000 });
  assert.match(asked, /schedules\?account\.id=0\.0\.1001/);
});
