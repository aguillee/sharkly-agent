// Selling from the user's own wallet. The NFT never leaves it: the wallet signs a
// permission for the SentX market over that one NFT, and SentX moves it only when
// someone buys it. Taking the listing down removes that permission.
//
//   prepare (SentX builds it, we inspect it) → the wallet signs and sends it → confirm
//   (we wait for Hedera to show it, then tell SentX)

import { randomUUID } from 'node:crypto';
import { Transaction } from '@hiero-ledger/sdk';
import { hbarToTinybar, tinybarToHbar } from './hbar.js';
import { inspectListing } from './listing-inspector.js';

const PREPARED_MS = 10 * 60_000;
const MAX_PRICE_HBAR = 10_000_000;
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

export class ListingError extends Error {
  constructor(message, status = 400) {
    super(message);
    this.status = status;
    this.shown = true;
  }
}

export function createListings({ db, sentx, mirror, market, audit, config, now = Date.now, wait = sleep }) {
  const get = (accountId, id) => db.get('SELECT * FROM listings WHERE id = ? AND account_id = ?', id, accountId);

  async function prepare(accountId, { action, token, serial, priceHbar }) {
    if (config.dryRun) throw new ListingError('This is a simulation, so nothing is listed on SentX.', 409);
    if (!/^0\.0\.\d+$/.test(token) || !Number.isInteger(serial) || serial < 1) throw new ListingError('That NFT is not valid.');
    if (action === 'list' && !(priceHbar >= 1 && priceHbar <= MAX_PRICE_HBAR)) throw new ListingError('Choose a price of at least 1 HBAR.');
    if ((await mirror.getNftOwner(token, serial)) !== accountId) throw new ListingError('That NFT is not in your wallet.', 403);

    const ask = { token_address: token, serial_number: serial, user_address: accountId };
    const res = action === 'list' ? await sentx.requestListTx({ ...ask, price: priceHbar }) : await sentx.requestUnlistTx(ask);
    if (!res.success) throw new ListingError(`SentX said: ${res.apimessage || 'no reason given'}`, 502);
    const skip = Boolean(res.skipOnChainApprove);
    const bytes = res.transBytes?.data ?? [];
    if (!skip) {
      if (!bytes.length) throw new ListingError('SentX did not send the transaction to sign.', 502);
      inspectListing(Transaction.fromBytes(Uint8Array.from(bytes)), { action, owner: accountId, token, serial, market: config.sentxMarketAccount });
    }
    // With the whole collection already approved for SentX, the permission over this one
    // NFT adds nothing, so the page first tries without asking the wallet (and its fee).
    const approvedForAll = !skip && (await mirror.getCollectionApprovals(accountId, config.sentxMarketAccount).catch(() => new Set())).has(token);
    const id = randomUUID();
    db.insert('listings', {
      id, account_id: accountId, action, token, serial, skip: skip ? 1 : 0,
      price_tb: action === 'list' ? hbarToTinybar(priceHbar) : null,
      code: res.saleVerificationCode, state: 'prepared', created_at: now(), updated_at: now(),
    });
    return { id, skip, approvedForAll, bytes: skip ? null : Buffer.from(bytes).toString('base64') };
  }

  /** The wallet sent it. Hedera must show it went through before SentX hears about it. */
  async function confirm(accountId, id, txId) {
    const l = get(accountId, id);
    if (!l || l.state !== 'prepared') throw new ListingError('That listing is not waiting for a signature.', 404);
    if (now() - l.created_at > PREPARED_MS) throw new ListingError('It took too long. Try again.', 410);
    let transactionId = 'skip';
    if (txId) {
      if (!String(txId).startsWith(`${accountId}@`)) throw new ListingError('That transaction is not from your wallet.');
      let result = null;
      for (let i = 0; i < 15 && result === null; i++) {
        result = await mirror.getTransactionResult(txId).catch(() => null);
        if (result === null) await wait(2000);
      }
      if (result !== 'SUCCESS') {
        db.run(`UPDATE listings SET state = 'failed', tx_id = ?, error = ?, updated_at = ? WHERE id = ?`, txId, result ?? 'not seen', now(), id);
        throw new ListingError(result ? `Hedera answered ${result}.` : 'Hedera has not shown the signature yet. Try again in a minute.', 502);
      }
      transactionId = txId;
    }
    const ask = { saleVerificationCode: l.code, transactionId, user_address: accountId };
    // SentX answers a refusal either as success false or as an HTTP error; both mean the same here.
    const res = await (l.action === 'list' ? sentx.confirmList(ask) : sentx.confirmUnlist(ask)).catch((err) => {
      const said = String(err.message).match(/"apimessage":"([^"]*)"/)?.[1];
      if (!said && !/ 4\d\d /.test(String(err.message))) throw err;
      return { success: false, apimessage: said ?? 'refused' };
    });
    if (res?.success === false && !txId && !l.skip) {
      // SentX wants its own signature after all: the listing stays ready for the wallet.
      return { done: false, needsSignature: true };
    }
    if (res?.success === false) {
      db.run(`UPDATE listings SET state = 'failed', tx_id = ?, error = ?, updated_at = ? WHERE id = ?`, txId, res.apimessage ?? 'refused', now(), id);
      throw new ListingError(`SentX said: ${res.apimessage || 'no reason given'}`, 502);
    }
    db.run(`UPDATE listings SET state = 'done', tx_id = ?, updated_at = ? WHERE id = ?`, txId, now(), id);
    audit.record({
      accountId,
      type: l.action === 'list' ? 'nft_listed' : 'nft_unlisted',
      data: { token: l.token, serial: l.serial, priceHbar: l.price_tb ? tinybarToHbar(l.price_tb) : null, tx: txId },
    });
    return { done: true, tx: txId };
  }

  /** What is in the wallet, in collections that trade on SentX, with what is listed. */
  /**
   * Every NFT in the wallet. Those of collections that do not trade on SentX come with
   * onSentx false: they can be sent to someone, never sold here.
   */
  async function mine(accountId) {
    const nfts = await mirror.getAccountNfts(accountId);
    const tokens = [...new Set(nfts.map((n) => n.token))];
    const known = new Map();
    // One after the other: the first fills the cache of collections, and SentX allows few requests a second.
    for (const token of tokens) {
      const collection = await market.getCollection(token);
      if (collection) known.set(token, collection);
      else if (await market.isSupported(token)) known.set(token, { name: (await mirror.getToken(token).catch(() => null))?.name?.trim() || token });
      else known.set(token, { name: (await mirror.getToken(token).catch(() => null))?.name?.trim() || token, offSentx: true });
    }
    const prices = new Map(
      db.all(`SELECT token, serial, price_tb FROM listings WHERE account_id = ? AND state = 'done' ORDER BY updated_at`, accountId)
        .map((l) => [`${l.token}/${l.serial}`, l.price_tb]),
    );
    // SentX says what is for sale. A permission over one NFT is not enough to tell: with a
    // permission over the whole collection, every listed NFT has none of its own.
    const approved = await mirror.getCollectionApprovals(accountId, config.sentxMarketAccount).catch(() => new Set());
    const onSale = new Map((await market.getListingsBy(accountId).catch(() => [])).map((l) => [`${l.token}/${l.serial}`, l.priceTinybar]));
    // The collections with a floor first, the most valuable on top.
    return nfts
      .filter((n) => known.has(n.token))
      .sort((a, b) => (known.get(b.token).floor ?? -1) - (known.get(a.token).floor ?? -1))
      .map((n) => {
        const c = known.get(n.token);
        const key = `${n.token}/${n.serial}`;
        const listed = onSale.has(key) || n.spender === config.sentxMarketAccount;
        const price = listed ? onSale.get(key) ?? prices.get(key) : null;
        return {
          token: n.token, serial: n.serial,
          collection: c?.name ?? n.token, slug: c?.slug ?? null, cover: c?.image ?? null, floor: c?.floor ?? null,
          listed, priceHbar: price ? tinybarToHbar(price) : null,
          collectionApproved: approved.has(n.token),
          ...(c.offSentx ? { onSentx: false } : {}),
        };
      });
  }

  return { prepare, confirm, mine };
}
