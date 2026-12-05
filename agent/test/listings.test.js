import test from 'node:test';
import assert from 'node:assert/strict';
import { AccountAllowanceApproveTransaction, AccountAllowanceDeleteTransaction, AccountId, Hbar, NftId, TokenId, TransactionId } from '@hiero-ledger/sdk';
import { openDb } from '../db.js';
import { inspectListing } from '../listing-inspector.js';
import { createListings } from '../listings.js';

const OWNER = '0.0.1001';
const MARKET = '0.0.10479056';
const TOKEN = '0.0.7235629';
const nft = (serial = 1079, token = TOKEN) => new NftId(TokenId.fromString(token), serial);
const frozen = (tx, payer = OWNER) => tx.setTransactionId(TransactionId.generate(payer)).setNodeAccountIds([new AccountId(3)]).freeze();
const approve = ({ serial, token, spender = MARKET, payer, hbar } = {}) => {
  const tx = new AccountAllowanceApproveTransaction().approveTokenNftAllowance(nft(serial, token), OWNER, spender);
  if (hbar) tx.approveHbarAllowance(OWNER, MARKET, new Hbar(hbar));
  return frozen(tx, payer);
};
const expected = { action: 'list', owner: OWNER, token: TOKEN, serial: 1079, market: MARKET };

test('a listing permission passes only for that NFT, that owner and the SentX market', () => {
  assert.equal(inspectListing(approve(), expected), true);
  for (const [tx, reason] of [
    [approve({ serial: 1080 }), /other NFTs/],
    [approve({ token: '0.0.42' }), /collection 0\.0\.42/],
    [approve({ spender: '0.0.666' }), /not the SentX market/],
    [approve({ payer: '0.0.9' }), /owner does not pay/],
    [approve({ hbar: 5 }), /HBAR or tokens/],
    [frozen(new AccountAllowanceDeleteTransaction().deleteAllTokenNftAllowances(nft(), OWNER)), /unexpected type/],
  ]) assert.throws(() => inspectListing(tx, expected), reason);
});

test('taking a listing down only removes the permission over that NFT', () => {
  const tx = frozen(new AccountAllowanceDeleteTransaction().deleteAllTokenNftAllowances(nft(), OWNER));
  assert.equal(inspectListing(tx, { ...expected, action: 'unlist' }), true);
  assert.throws(() => inspectListing(tx, { ...expected, action: 'unlist', serial: 7 }), /other NFTs/);
});

function setup({ dryRun = false, owner = OWNER, result = 'SUCCESS', bytes = approve().toBytes(), approvedForAll = false, confirmed = { success: true } } = {}) {
  const db = openDb(':memory:');
  const told = [];
  const events = [];
  const sentx = {
    requestListTx: async (p) => (told.push(['list', p]), { success: true, saleVerificationCode: 'code1', transBytes: { data: [...bytes] } }),
    confirmList: async (p) => { told.push(['confirm', p]); if (confirmed instanceof Error) throw confirmed; return confirmed; },
  };
  const mirror = {
    getNftOwner: async () => owner,
    getCollectionApprovals: async () => new Set(approvedForAll ? [TOKEN] : []),
    getToken: async () => ({ name: 'Other' }),
    getTransactionResult: async () => result,
    getAccountNfts: async () => [
      { token: TOKEN, serial: 1079, spender: MARKET },
      { token: TOKEN, serial: 12, spender: null },
      { token: '0.0.5', serial: 1, spender: null },
    ],
  };
  const market = {
    getCollection: async (token) => (token === TOKEN ? { name: 'Hashly Dragons', image: 'cover.png', floor: 149 } : null),
    isSupported: async () => false,
    // Listed on SentX with a permission over the whole collection, so it has no spender of its own.
    getListingsBy: async () => [{ token: TOKEN, serial: 12, priceTinybar: 9_000_000_000, seller: OWNER }],
  };
  const audit = { record: (e) => events.push(e) };
  const listings = createListings({ db, sentx, mirror, market, audit, config: { dryRun, sentxMarketAccount: MARKET }, wait: async () => {} });
  return { db, listings, told, events };
}

test('a listing is prepared, signed by the wallet and only then confirmed with SentX', async () => {
  const { listings, told, events } = setup();
  const { id, bytes, skip } = await listings.prepare(OWNER, { action: 'list', token: TOKEN, serial: 1079, priceHbar: 120 });
  assert.equal(skip, false);
  assert.ok(bytes.length > 50);
  assert.deepEqual(told, [['list', { token_address: TOKEN, serial_number: 1079, user_address: OWNER, price: 120 }]]);
  await assert.rejects(listings.confirm(OWNER, id, '0.0.9@1.2'), /not from your wallet/);
  await assert.rejects(listings.confirm('0.0.77', id, `${OWNER}@1.2`), /not waiting/);
  assert.deepEqual(await listings.confirm(OWNER, id, `${OWNER}@1.2`), { done: true, tx: `${OWNER}@1.2` });
  assert.deepEqual(told[1], ['confirm', { saleVerificationCode: 'code1', transactionId: `${OWNER}@1.2`, user_address: OWNER }]);
  assert.equal(events[0].type, 'nft_listed');
  assert.equal(events[0].data.priceHbar, 120);
  await assert.rejects(listings.confirm(OWNER, id, `${OWNER}@1.2`), /not waiting/);
  const mine = await listings.mine(OWNER);
  assert.deepEqual(mine.map((n) => [n.serial, n.listed, n.priceHbar]), [[1079, true, 120], [12, true, 90], [1, false, null]]);
  // An NFT of a collection that SentX does not trade is still yours to send, never to sell.
  assert.equal(mine[2].onSentx, false);
  assert.equal(mine[2].collection, 'Other');
});

test('nothing is asked from SentX for an NFT that is not yours, in a simulation or for a bad transaction', async () => {
  await assert.rejects(setup({ owner: '0.0.5' }).listings.prepare(OWNER, { action: 'list', token: TOKEN, serial: 1079, priceHbar: 10 }), /not in your wallet/);
  await assert.rejects(setup({ dryRun: true }).listings.prepare(OWNER, { action: 'list', token: TOKEN, serial: 1079, priceHbar: 10 }), /simulation/);
  await assert.rejects(setup().listings.prepare(OWNER, { action: 'list', token: TOKEN, serial: 1079, priceHbar: 0 }), /at least 1 HBAR/);
  await assert.rejects(setup({ bytes: approve({ spender: '0.0.666' }).toBytes() }).listings.prepare(OWNER, { action: 'list', token: TOKEN, serial: 1079, priceHbar: 10 }), /not the SentX market/);
});

test('SentX is not told when Hedera rejected the signature', async () => {
  const { listings, told } = setup({ result: 'INVALID_SIGNATURE' });
  const { id } = await listings.prepare(OWNER, { action: 'list', token: TOKEN, serial: 1079, priceHbar: 50 });
  await assert.rejects(listings.confirm(OWNER, id, `${OWNER}@1.2`), /INVALID_SIGNATURE/);
  assert.equal(told.filter(([kind]) => kind === 'confirm').length, 0);
});

test('with the collection already approved, it first tries without a signature and asks for one if SentX refuses', async () => {
  const ok = setup({ approvedForAll: true });
  const first = await ok.listings.prepare(OWNER, { action: 'list', token: TOKEN, serial: 1079, priceHbar: 30 });
  assert.equal(first.approvedForAll, true);
  assert.deepEqual(await ok.listings.confirm(OWNER, first.id, null), { done: true, tx: null });
  assert.equal(ok.told[1][1].transactionId, 'skip');

  const refused = setup({ approvedForAll: true, confirmed: { success: false, response: 'not approved' } });
  const second = await refused.listings.prepare(OWNER, { action: 'list', token: TOKEN, serial: 1079, priceHbar: 30 });
  assert.deepEqual(await refused.listings.confirm(OWNER, second.id, null), { done: false, needsSignature: true });

  // SentX may refuse with an HTTP error instead: it still asks the wallet, never fails the page.
  const mismatch = new Error('SentX confirmList 400 on https://api.sentx.io/x: {"success":false,"apimessage":"Transaction verification failed. Security check failed. CODE=TXMISMATCH"}');
  const http = setup({ approvedForAll: true, confirmed: mismatch });
  const third = await http.listings.prepare(OWNER, { action: 'list', token: TOKEN, serial: 1079, priceHbar: 30 });
  assert.deepEqual(await http.listings.confirm(OWNER, third.id, null), { done: false, needsSignature: true });
  const signed = await http.listings.prepare(OWNER, { action: 'list', token: TOKEN, serial: 1079, priceHbar: 30 });
  await assert.rejects(http.listings.confirm(OWNER, signed.id, `${OWNER}@1.2`), /SentX said: Transaction verification failed/);
});
