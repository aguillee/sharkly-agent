import test from 'node:test';
import assert from 'node:assert/strict';
import { AccountId, Hbar, NftId, TokenId, Transaction, TransactionId, TransferTransaction } from '@hiero-ledger/sdk';
import { inspectSale, UnsafeSaleError } from '../sale-inspector.js';
import { hbarToTinybar } from '../hbar.js';

const AGENT = '0.0.1001';
const SELLER = '0.0.2002';
const TOKEN = '0.0.1236771';
const expected = { agent: AGENT, token: TOKEN, serial: 7, priceTinybar: hbarToTinybar(90) };

/** Builds a sale shaped like the real ones on mainnet, and sends it through bytes as SentX does. */
function sale({ pays = 90, token = TOKEN, serial = 7, to = AGENT, from = SELLER, extra = () => {}, fee = 1 } = {}) {
  const tx = new TransferTransaction()
    .addHbarTransfer(AGENT, new Hbar(-pays))
    .addHbarTransfer(SELLER, new Hbar(pays - 2))
    .addHbarTransfer('0.0.3003', new Hbar(2))
    .addApprovedNftTransfer(new NftId(TokenId.fromString(token), serial), from, to)
    .setMaxTransactionFee(new Hbar(fee));
  extra(tx);
  tx.setTransactionId(TransactionId.generate(AGENT)).setNodeAccountIds([new AccountId(3), new AccountId(4)]).freeze();
  return Transaction.fromBytes(tx.toBytes());
}

test('accepts the agreed sale', () => {
  const result = inspectSale(sale(), expected);
  assert.equal(result.paysTinybar, hbarToTinybar(90));
  assert.equal(result.seller, SELLER);
});

test('refuses anything that differs from the agreement', () => {
  const cases = [
    [sale({ pays: 91 }), /more than the agreed price/],
    [sale({ serial: 8 }), /it sells/],
    [sale({ token: '0.0.55' }), /it sells/],
    [sale({ to: '0.0.666' }), /sends the NFT to/],
    [sale({ fee: 50 }), /network fee/],
    [sale({ extra: (tx) => tx.addTokenTransfer('0.0.9', AGENT, -5).addTokenTransfer('0.0.9', SELLER, 5) }), /fungible/],
    [sale({ extra: (tx) => tx.addNftTransfer(new NftId(TokenId.fromString('0.0.77'), 1), AGENT, SELLER) }), /2 NFTs/],
    [sale({ extra: (tx) => tx.addApprovedHbarTransfer(AccountId.fromString('0.0.4242'), new Hbar(-10)).addHbarTransfer(SELLER, new Hbar(10)) }), /also charges 0.0.4242/],
  ];
  for (const [tx, reason] of cases) assert.throws(() => inspectSale(tx, expected), (e) => e instanceof UnsafeSaleError && reason.test(e.message), String(reason));
});

test('refuses other transaction types', () => {
  assert.throws(() => inspectSale({}, expected), UnsafeSaleError);
});
