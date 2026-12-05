import test from 'node:test';
import assert from 'node:assert/strict';
import { openDb } from '../db.js';
import { createChatFees } from '../fees.js';

const ME = '0.0.1001';
const CHAT = '11111111-2222-3333-4444-555555555555';
const OTHER = '22222222-2222-3333-4444-555555555555';

function setup({ simulated = false } = {}) {
  const db = openDb(':memory:');
  const events = [];
  const pulls = [];
  const chain = { simulated, preparePull: async (p) => { pulls.push(p); return { txId: 'x', submit: async () => 'SUCCESS' }; } };
  const mirror = {
    getAllowance: async () => ({ usable: 500_000_000 }),
    getHbarTransfers: async (tx) => (tx.endsWith('.9')
      ? { result: 'SUCCESS', transfers: [{ account: '0.0.9', amount: 50_000_000 }] }
      : { result: 'SUCCESS', transfers: [{ account: ME, amount: -100_000_000 }, { account: '0.0.9', amount: 100_000_000 }] }),
  };
  const fees = createChatFees({ db, chain, mirror, audit: { record: (e) => events.push(e) }, config: { chatFeeHbar: 1, agentAccountId: '0.0.9' }, wait: async () => {} });
  return { fees, events, pulls };
}

test('a new chat always asks the wallet for 1 HBAR and never takes it from the spending limit', async () => {
  const { fees, pulls } = setup();
  await assert.rejects(fees.charge(ME, CHAT), (err) => err.code === 'pay_in_wallet' && err.status === 402);
  assert.equal(pulls.length, 0);
});

test('a plain transfer from the wallet to the agent starts the chat, once, and a closed chat takes no more messages', async () => {
  const { fees, events } = setup();
  await assert.rejects(fees.payInWallet(ME, CHAT, '0.0.2002@1.1'), /not from your wallet/);
  await assert.rejects(fees.payInWallet(ME, CHAT, `${ME}@1.9`), /did not reach the agent/);
  assert.deepEqual(await fees.payInWallet(ME, CHAT, `${ME}@1.1`), { paid: true });
  assert.equal(await fees.charge(ME, CHAT), 0);
  assert.equal(events[0].type, 'chat_fee');
  assert.equal(events[0].data.how, 'wallet');
  await assert.rejects(fees.payInWallet(ME, OTHER, `${ME}@1.1`), /already started/);
  fees.close(ME, CHAT);
  assert.equal(fees.closed(ME, CHAT), true);
  await assert.rejects(fees.charge(ME, CHAT), /finished/);
});

test('a simulation charges nothing', async () => {
  const { fees } = setup({ simulated: true });
  assert.equal(await fees.charge(ME, CHAT), 0);
  assert.equal(await fees.charge(ME, CHAT), 0);
});
