import test from 'node:test';
import assert from 'node:assert/strict';
import { openDb } from '../db.js';
import { createChatFees } from '../fees.js';

const ME = '0.0.1001';
const CHAT = '11111111-2222-3333-4444-555555555555';

function setup({ usable = 500_000_000, outcome = 'SUCCESS' } = {}) {
  const db = openDb(':memory:');
  const pulls = [];
  const events = [];
  const chain = { simulated: false, preparePull: async (p) => { pulls.push(p); return { txId: `0.0.9@${pulls.length}.0`, submit: async () => outcome }; } };
  const mirror = { getAllowance: async () => ({ usable }) };
  const fees = createChatFees({ db, chain, mirror, audit: { record: (e) => events.push(e) }, config: { chatFeeHbar: 1, agentAccountId: '0.0.9' } });
  return { fees, pulls, events };
}

test('a new chat pays 1 HBAR once, through the allowance, and a closed chat takes no more messages', async () => {
  const { fees, pulls, events } = setup();
  assert.equal(await fees.charge(ME, CHAT), 1);
  assert.equal(await fees.charge(ME, CHAT), 0);
  assert.equal(pulls.length, 1);
  assert.equal(pulls[0].priceTinybar, 100_000_000);
  assert.equal(events[0].type, 'chat_fee');
  fees.close(ME, CHAT);
  assert.equal(fees.closed(ME, CHAT), true);
  await assert.rejects(fees.charge(ME, CHAT), /finished/);
});

test('without enough limit, or when Hedera refuses, nothing is charged', async () => {
  const short = setup({ usable: 10 });
  await assert.rejects(short.fees.charge(ME, CHAT), /spending limit/);
  assert.equal(short.pulls.length, 0);
  const refused = setup({ outcome: 'INSUFFICIENT_PAYER_BALANCE' });
  await assert.rejects(refused.fees.charge(ME, CHAT), /nothing was charged/);
  assert.equal(refused.events.length, 0);
});
