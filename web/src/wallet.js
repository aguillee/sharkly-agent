// HashPack and other Hedera wallets through WalletConnect. Loaded on demand,
// because the Hedera SDK is heavy and most visits do not need to sign anything.

import { LedgerId, Transaction } from '@hiero-ledger/sdk';
import {
  DAppConnector,
  HederaChainId,
  HederaJsonRpcMethod,
  HederaSessionEvent,
} from '@hashgraph/hedera-wallet-connect';
import { allowanceTransaction, associateTransaction, collectionTransaction, END_DAYS, endTransaction, sendTransaction, paymentTransaction } from './allowance.js';
import { chooseWallet } from './connect.js';

let connector;

async function getConnector({ projectId, network }) {
  if (connector) return connector;
  if (!projectId) throw new Error('Wallet connection is not configured on this server.');
  const mainnet = network === 'mainnet';
  const created = new DAppConnector(
    {
      name: 'Sharkly',
      description: 'Your agent for Hedera NFTs, to buy and to sell',
      url: location.origin,
      icons: [`${location.origin}/sharkly-icon.png`],
    },
    mainnet ? LedgerId.MAINNET : LedgerId.TESTNET,
    projectId,
    Object.values(HederaJsonRpcMethod),
    [HederaSessionEvent.ChainChanged, HederaSessionEvent.AccountsChanged],
    [mainnet ? HederaChainId.Mainnet : HederaChainId.Testnet],
  );
  await created.init({ logger: 'error' });
  connector = created;
  return connector;
}

/** A session the browser kept but the wallet may have closed or let expire. */
function alive(dapp, signer) {
  try {
    const session = dapp.walletConnectClient?.session.get(signer.topic);
    return Boolean(session) && session.expiry * 1000 > Date.now() + 60_000;
  } catch {
    return false;
  }
}

/** Returns the signer of the connected account, opening the wallet dialog if needed. */
async function getSigner(settings, accountId, { fresh = false } = {}) {
  const dapp = await getConnector(settings);
  // Signing in starts from a clean slate: an old session the wallet no longer answers
  // would leave the connection waiting forever.
  if (fresh && (dapp.signers.length || dapp.walletConnectClient?.core.pairing.getPairings().length)) {
    await Promise.race([dapp.disconnectAll().catch(() => {}), new Promise((r) => setTimeout(r, 4000))]);
    dapp.signers = [];
  }
  const find = () => dapp.signers.findLast((s) => (!accountId || s.getAccountId().toString() === accountId) && alive(dapp, s));
  if (!find()) await chooseWallet(dapp, settings.network);
  const signer = find();
  if (!signer) throw new Error(`Choose account ${accountId} in your wallet.`);
  return signer;
}

export async function connectAccount(settings) {
  return (await getSigner(settings, undefined, { fresh: true })).getAccountId().toString();
}

export async function signMessage(settings, accountId, message) {
  const dapp = await getConnector(settings);
  const result = await dapp.signMessage({ signerAccountId: `hedera:${settings.network}:${accountId}`, message });
  const signature = result?.signatureMap ?? result?.result?.signatureMap;
  if (!signature) throw new Error('The wallet did not return a signature.');
  return signature;
}

/** Schedules the end of the allowance on Hedera, END_DAYS from now. */
export async function scheduleEnd(settings, accountId) {
  const signer = await getSigner(settings, accountId);
  const at = new Date(Date.now() + END_DAYS * 86_400_000);
  const tx = endTransaction({ owner: accountId, spender: settings.agentAccountId, at });
  const response = await tx.executeWithSigner(signer);
  return response.transactionId.toString();
}

/** Signs and sends a transaction prepared by SentX and already checked by Sharkly. */
export async function sendPrepared(settings, accountId, base64) {
  const signer = await getSigner(settings, accountId);
  const tx = Transaction.fromBytes(Uint8Array.from(atob(base64), (c) => c.charCodeAt(0)));
  const response = await tx.executeWithSigner(signer);
  return response.transactionId.toString();
}

/** Associates the collection with the wallet, so it can receive its NFTs. */
export async function associateToken(settings, accountId, token) {
  const signer = await getSigner(settings, accountId);
  const response = await associateTransaction({ owner: accountId, token }).executeWithSigner(signer);
  return response.transactionId.toString();
}

/** Pays HBAR from the wallet to the agent, such as the fee of a new chat. Returns the transaction id. */
export async function payAgent(settings, accountId, hbar, memo) {
  const signer = await getSigner(settings, accountId);
  const response = await paymentTransaction({ owner: accountId, to: settings.agentAccountId, hbar, memo }).executeWithSigner(signer);
  return response.transactionId.toString();
}

/** Sends up to 10 NFTs in one signature. Returns the transaction id. */
export async function sendNfts(settings, accountId, { items, how, at, memo }) {
  const signer = await getSigner(settings, accountId);
  const response = await sendTransaction({ owner: accountId, items, how, at, memo }).executeWithSigner(signer);
  return response.transactionId.toString();
}

/** One signature that lets SentX list every NFT of this collection. */
export async function approveCollection(settings, accountId, token) {
  const signer = await getSigner(settings, accountId);
  const tx = collectionTransaction({ owner: accountId, token, market: settings.sentxMarketAccount });
  const response = await tx.executeWithSigner(signer);
  return response.transactionId.toString();
}

/** Sets the allowance to exactly this amount. Zero revokes it. */
export async function approveAllowance(settings, accountId, hbar) {
  const signer = await getSigner(settings, accountId);
  const tx = allowanceTransaction({ owner: accountId, spender: settings.agentAccountId, hbar });
  const response = await tx.executeWithSigner(signer);
  return response.transactionId.toString();
}

/**
 * Closes every session with the wallet and forgets them in this browser, so the next
 * connection starts clean without clearing the cache by hand.
 */
export async function disconnect(settings) {
  const dapp = connector ?? (settings ? await getConnector(settings).catch(() => null) : null);
  connector = null;
  await Promise.race([dapp?.disconnectAll().catch(() => {}), new Promise((r) => setTimeout(r, 4000))]);
  for (const key of Object.keys(localStorage)) if (/wc@2|walletconnect|wc_|wallet_connect/i.test(key)) localStorage.removeItem(key);
  await new Promise((resolve) => {
    const request = indexedDB.deleteDatabase('WALLET_CONNECT_V2_INDEXED_DB');
    request.onsuccess = request.onerror = request.onblocked = resolve;
    setTimeout(resolve, 2000);
  });
}
