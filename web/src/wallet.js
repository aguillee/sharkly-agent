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

let connector;

// The WalletConnect window in Sharkly's own look: its azure, its type, soft glass behind.
const FONT = "'Schibsted Grotesk Variable', system-ui, sans-serif";
const THEME = {
  '--wcm-accent-color': '#0b6fe0',
  '--wcm-accent-fill-color': '#ffffff',
  '--wcm-background-color': '#1784f2',
  '--wcm-font-family': FONT,
  '--wcm-container-border-radius': '24px',
  '--wcm-background-border-radius': '24px',
  '--wcm-button-border-radius': '12px',
  '--wcm-secondary-button-border-radius': '12px',
  '--wcm-icon-button-border-radius': '12px',
  '--wcm-input-border-radius': '12px',
  '--wcm-wallet-icon-border-radius': '14px',
  '--wcm-wallet-icon-large-border-radius': '24px',
  '--wcm-overlay-background-color': 'rgb(10 37 48 / 18%)',
  '--wcm-overlay-backdrop-filter': 'blur(10px) saturate(140%)',
  '--wcm-text-big-bold-weight': '500',
  '--wcm-text-big-bold-letter-spacing': '-0.02em',
  '--wcm-text-medium-regular-weight': '500',
  '--wcm-text-medium-regular-letter-spacing': '-0.01em',
  '--wcm-text-small-regular-weight': '500',
  '--wcm-text-small-regular-letter-spacing': '0',
  '--wcm-text-small-thin-weight': '400',
  '--wcm-text-small-thin-letter-spacing': '0',
  '--wcm-text-xsmall-bold-weight': '500',
  '--wcm-text-xsmall-bold-text-transform': 'none',
  '--wcm-text-xsmall-bold-letter-spacing': '0',
  '--wcm-text-xsmall-regular-weight': '400',
};

// The window lives in shadow roots that WalletConnect redraws as you move between its
// screens, so while it is open each new part gets Sharkly's name and icon instead of theirs.
const ICON = `${location.origin}/sharkly-icon.png`;
const BRAND = {
  'WCM-MODAL-BACKCARD': `#wcm-wc-logo { display: none; }
    .wcm-toolbar::before { content: 'Sharkly'; display: flex; align-items: center; height: 28px; padding-left: 36px;
      background: url(${ICON}) left center / 28px no-repeat; color: #fff; font: 500 17px/1 ${FONT}; letter-spacing: -0.01em; }`,
  'WCM-QRCODE': `div { position: relative; }
    div > svg[width="96"] { visibility: hidden; }
    div::after { content: ''; position: absolute; top: 50%; left: 50%; width: 76px; height: 76px; transform: translate(-50%, -50%);
      border-radius: 18px; background: url(${ICON}) center / cover; }`,
};

function brand(root) {
  for (const el of root.querySelectorAll('*')) {
    if (!el.shadowRoot) continue;
    const css = BRAND[el.tagName];
    if (css && !el.shadowRoot.querySelector('style[data-sharkly]')) {
      const style = document.createElement('style');
      style.dataset.sharkly = '';
      style.textContent = css;
      el.shadowRoot.append(style);
    }
    brand(el.shadowRoot);
  }
}

function brandWhileOpen(modal) {
  let timer;
  modal.subscribeModal(({ open }) => {
    clearInterval(timer);
    if (!open) return;
    const run = () => { const root = document.querySelector('wcm-modal')?.shadowRoot; if (root) brand(root); };
    run();
    timer = setInterval(run, 150);
  });
}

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
  created.walletConnectModal.setTheme({ themeMode: 'light', themeVariables: THEME });
  brandWhileOpen(created.walletConnectModal);
  await created.init({ logger: 'error' });
  connector = created;
  return connector;
}

/** Returns the signer of the connected account, opening the wallet dialog if needed. */
async function getSigner(settings, accountId) {
  const dapp = await getConnector(settings);
  const find = () => dapp.signers.findLast((s) => !accountId || s.getAccountId().toString() === accountId);
  if (!find()) await dapp.openModal(undefined, true);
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
