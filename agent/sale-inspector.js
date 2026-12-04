// SentX hands us a ready-made transaction to sign. Before the agent signs it,
// this module checks that it does what we agreed and nothing else.

import { TransferTransaction } from '@hiero-ledger/sdk';
import { hbarToTinybar } from './hbar.js';

const MAX_NETWORK_FEE_TINYBAR = hbarToTinybar(5);

export class UnsafeSaleError extends Error {}

const refuse = (reason) => {
  throw new UnsafeSaleError(`SentX transaction refused: ${reason}`);
};

/**
 * @param tx        Transaction decoded from the SentX bytes
 * @param expected  { agent, token, serial, priceTinybar }
 */
export function inspectSale(tx, { agent, token, serial, priceTinybar }) {
  if (!(tx instanceof TransferTransaction)) refuse(`unexpected type ${tx?.constructor?.name}`);
  if (!tx.transactionId) refuse('it has no transaction id');

  // HBAR: the agent may lose at most the agreed price.
  let agentDelta = 0;
  let total = 0;
  for (const { accountId, amount, isApproved } of tx.hbarTransfersList) {
    const tinybar = Number(amount.toTinybars().toString());
    total += tinybar;
    if (accountId.toString() === agent) agentDelta += tinybar;
    else if (tinybar < 0) refuse(`it also charges ${accountId}${isApproved ? ' through an allowance' : ''}`);
  }
  if (total !== 0) refuse('HBAR amounts do not add up');
  if (-agentDelta > priceTinybar) refuse('it charges more than the agreed price');

  // Fungible tokens are never part of an HBAR sale.
  for (const [tokenId, accounts] of tx.tokenTransfers) {
    if ([...accounts].length) refuse(`it moves fungible token ${tokenId}`);
  }

  // NFTs: exactly one, the agreed one, and it ends in the agent account.
  const nfts = [];
  for (const [tokenId, transfers] of tx.nftTransfers) {
    for (const t of transfers) nfts.push({ token: tokenId.toString(), serial: Number(t.serial.toString()), to: t.recipient.toString(), from: t.sender.toString() });
  }
  if (nfts.length !== 1) refuse(`it moves ${nfts.length} NFTs instead of one`);
  const [nft] = nfts;
  if (nft.token !== token || nft.serial !== Number(serial)) refuse(`it sells ${nft.token} #${nft.serial}`);
  if (nft.to !== agent) refuse(`it sends the NFT to ${nft.to}`);
  if (nft.from === agent) refuse('the agent is also the seller');

  const payer = tx.transactionId.accountId?.toString();
  const maxFee = Number(tx.maxTransactionFee?.toTinybars().toString() ?? 0);
  if (payer === agent && maxFee > MAX_NETWORK_FEE_TINYBAR) refuse('the network fee limit is too high');

  return { transactionId: tx.transactionId.toString(), paysTinybar: -agentDelta, seller: nft.from };
}
