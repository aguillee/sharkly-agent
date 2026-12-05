// To sell, SentX hands over a transaction for the owner's wallet to sign. Before
// the wallet sees it, this module checks that it only does what was asked: give
// the SentX market permission over that one NFT, or take that permission back.

import { AccountAllowanceApproveTransaction, AccountAllowanceDeleteTransaction } from '@hiero-ledger/sdk';

export class UnsafeListingError extends Error {
  status = 502;
  shown = true;
}

const refuse = (reason) => {
  throw new UnsafeListingError(`SentX transaction refused: ${reason}`);
};

const nftAllowances = (tx) => (tx instanceof AccountAllowanceApproveTransaction ? tx.tokenNftApprovals : tx._nftAllowances) ?? [];

/**
 * @param tx        Transaction decoded from the SentX bytes
 * @param expected  { action: 'list'|'unlist', owner, token, serial, market }
 */
export function inspectListing(tx, { action, owner, token, serial, market }) {
  const Type = action === 'list' ? AccountAllowanceApproveTransaction : AccountAllowanceDeleteTransaction;
  if (!(tx instanceof Type)) refuse(`unexpected type ${tx?.constructor?.name}`);
  if (tx.transactionId?.accountId?.toString() !== owner) refuse('the owner does not pay for it');
  if (action === 'list' && (tx.hbarApprovals.length || tx.tokenApprovals.length)) refuse('it also allows spending HBAR or tokens');

  const list = nftAllowances(tx);
  if (list.length !== 1) refuse(`it touches ${list.length} NFT permissions`);
  const [a] = list;
  if (a.tokenId.toString() !== token) refuse(`it is about collection ${a.tokenId}`);
  if (a.allSerials || a.serialNumbers?.length !== 1 || Number(a.serialNumbers[0]) !== serial) refuse('it covers other NFTs of the collection');
  if (a.ownerAccountId && a.ownerAccountId.toString() !== owner) refuse(`it is for the NFTs of ${a.ownerAccountId}`);
  if (action === 'list') {
    if (a.spenderAccountId?.toString() !== market) refuse(`it gives the NFT to ${a.spenderAccountId}, which is not the SentX market`);
    if (a.delegatingSpender) refuse('it lets someone else hand the permission on');
  }
  return true;
}
