// HashPack and other Hedera wallets through WalletConnect. Loaded on demand,
// because the Hedera SDK is heavy and most visits do not need to sign anything.

import { LedgerId, Transaction } from '@hiero-ledger/sdk';
import {
  DAppConnector,
  HederaChainId,
  HederaJsonRpcMethod,
  HederaSessionEvent,
} from '@hashgraph/hedera-wallet-connect';
import { allowanceTransaction, END_DAYS, endTransaction } from './allowance.js';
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

/** Returns the signer of the connected account, opening the wallet dialog if needed. */
async function getSigner(settings, accountId) {
  const dapp = await getConnector(settings);
  const find = () => dapp.signers.findLast((s) => !accountId || s.getAccountId().toString() === accountId);
  if (!find()) await chooseWallet(dapp, settings.network);
  const signer = find();
  if (!signer) throw new Error(`Choose account ${accountId} in your wallet.`);
  return signer;
}

export async function connectAccount(settings) {
  return (await getSigner(settings)).getAccountId().toString();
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

/** Sets the allowance to exactly this amount. Zero revokes it. */
export async function approveAllowance(settings, accountId, hbar) {
  const signer = await getSigner(settings, accountId);
  const tx = allowanceTransaction({ owner: accountId, spender: settings.agentAccountId, hbar });
  const response = await tx.executeWithSigner(signer);
  return response.transactionId.toString();
}

export async function disconnect() {
  await connector?.disconnectAll().catch(() => {});
}
