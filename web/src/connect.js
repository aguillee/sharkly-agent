// Sharkly's own window to connect a Hedera wallet, in place of the generic WalletConnect one:
// the wallets installed in this browser on one side, the code for the phone on the other.

import QRCode from 'qrcode';
import { h } from './dom.js';
import { icon } from './icons.js';

const GET_WALLET = 'https://www.hashpack.app/download';

/**
 * Opens the window and resolves once a wallet approves the connection.
 * Rejects if the person closes it.
 */
export function chooseWallet(dapp, network) {
  return new Promise((resolve, reject) => {
    let uri = null;
    let showCode = true;
    let waitingFor = null; // the name of the wallet asked to approve
    let failed = null;
    let copied = false;
    let seen = 0;
    let done = false;

    const finish = (error, session) => {
      if (done) return;
      done = true;
      clearInterval(watch);
      document.removeEventListener('keydown', onKey);
      overlay.remove();
      opener?.focus?.();
      error ? reject(error) : resolve(session);
    };
    const cancel = () => finish(Object.assign(new Error('You closed the wallet window.'), { quiet: true }));
    const onKey = (e) => e.key === 'Escape' && cancel();

    // One pairing for the code and for copying it. Whichever wallet approves first wins.
    dapp
      .connect((value) => { uri = value; draw(); })
      .then((session) => finish(null, session))
      .catch((error) => { if (!done) { failed = error.message; draw(); } });

    const useExtension = (ext) => {
      waitingFor = ext.name;
      failed = null;
      draw();
      dapp
        .connectExtension(ext.id)
        .then((session) => finish(null, session))
        .catch((error) => { if (!done && waitingFor === ext.name) { waitingFor = null; failed = error.message; draw(); } });
    };

    const copy = async () => {
      if (!uri) return;
      await navigator.clipboard.writeText(uri).catch(() => {});
      copied = true;
      draw();
      setTimeout(() => { copied = false; draw(); }, 1800);
    };

    const opener = document.activeElement;
    const box = h('div', { class: 'connect', role: 'dialog', 'aria-modal': 'true', 'aria-labelledby': 'connect-title' });
    const overlay = h('div', { class: 'connect-overlay', onClick: (e) => e.target === overlay && cancel() }, box);
    document.body.append(overlay);
    document.addEventListener('keydown', onKey);

    // Wallets answer the page a moment after it asks, so the list fills in as they do.
    const watch = setInterval(() => { if (dapp.extensions.length !== seen) draw(); }, 300);

    function walletRow(ext) {
      const busy = waitingFor === ext.name;
      return h('button', { class: `connect-wallet${busy ? ' busy' : ''}`, type: 'button', onClick: () => useExtension(ext) },
        h('img', { src: ext.icon, alt: '', width: 40, height: 40 }),
        h('span', { class: 'connect-wallet-text' },
          h('span', { class: 'connect-wallet-name' }, ext.name),
          h('span', { class: busy ? 'connect-wallet-state waiting' : 'connect-wallet-state' }, busy ? `Approve it in ${ext.name}` : 'Installed')),
        icon(busy ? 'pulse' : 'arrow', 18));
    }

    function codePanel() {
      const code = h('div', { class: `connect-code${showCode ? ' shown' : ''}` });
      if (uri) {
        QRCode.toString(uri, { type: 'svg', margin: 0, errorCorrectionLevel: 'Q', color: { dark: '#0c2433', light: '#ffffff' } })
          .then((svg) => { code.innerHTML = svg; code.append(h('img', { class: 'connect-code-mark', src: '/sharkly-icon.png', alt: '' })); })
          .catch(() => {});
      }
      return h('div', { class: 'connect-phone' },
        h('div', { class: 'connect-code-frame' }, code,
          !showCode && h('button', { class: 'connect-reveal', type: 'button', disabled: !uri, onClick: () => { showCode = true; draw(); } },
            icon('scan', 22), uri ? 'Show the code' : 'Preparing the code…')),
        h('p', { class: 'connect-caption' }, 'Scan it with HashPack or Kabila on your phone'));
    }

    function draw() {
      seen = dapp.extensions.length;
      const installed = dapp.extensions.filter((ext) => ext.available);
      box.replaceChildren(
        h('header', { class: 'connect-head' },
          h('div', {},
            h('h2', { id: 'connect-title' }, 'Connect your wallet'),
            h('p', {}, 'Sharkly asks your wallet to sign. Your keys never leave it')),
          h('button', { class: 'icon-button', type: 'button', 'aria-label': 'Close', title: 'Close', onClick: cancel }, icon('x'))),
        h('div', { class: 'connect-body' },
          h('section', { class: 'connect-here' },
            h('h3', {}, 'In this browser'),
            installed.length
              ? h('div', { class: 'connect-list' }, installed.map(walletRow))
              : h('div', { class: 'connect-empty' },
                h('p', {}, 'No Hedera wallet found in this browser'),
                h('a', { href: GET_WALLET, target: '_blank', rel: 'noopener' }, 'Install HashPack', icon('out', 14))),
            h('h3', {}, 'Or paste the code in your wallet'),
            h('div', { class: 'connect-paste' },
              h('span', {}, uri ?? 'Preparing the code…'),
              h('button', { type: 'button', disabled: !uri, onClick: copy }, icon(copied ? 'check' : 'copy', 15), copied ? 'Copied' : 'Copy')),
            failed && h('p', { class: 'connect-error', role: 'alert' }, failed)),
          codePanel()),
        h('p', { class: 'connect-note' },
          'Sharkly is in beta, so use a secondary wallet with a small amount of HBAR. If anything goes wrong, write to ',
          h('a', { href: 'https://x.com/aguille_', target: '_blank', rel: 'noopener' }, '@aguille_'), ' on X.'),
        h('footer', { class: 'connect-foot' },
          installed.length ? h('a', { href: GET_WALLET, target: '_blank', rel: 'noopener' }, 'No wallet yet? Get HashPack', icon('arrow', 14)) : h('span'),
          h('span', { class: 'connect-network' }, icon('shield', 14), `Hedera ${network === 'mainnet' ? 'Mainnet' : 'Testnet'}`)));
    }

    draw();
    box.querySelector('.connect-wallet, .connect-reveal')?.focus();
  });
}
