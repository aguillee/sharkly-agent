import { closeDialog } from './actions.js';
import { ago, decisionChecks, decisionText, discardChecks, discardText, hbar, nftName, plain, PURCHASE, readable, TOOLS } from './format.js';
import { outcome, valueScale } from './order.js';
import { checkList, explorer, h, icon, iconButton, link, numbered, picture, sawTable } from './ui.js';

function dialog({ title, image, scanning, body }) {
  return h('div', { class: 'overlay', 'data-keep-scroll': 'study', onClick: (e) => { if (e.target === e.currentTarget) closeDialog(); } },
    h('article', { class: 'dialog', role: 'dialog', 'aria-modal': 'true', 'aria-label': title },
      h('div', { class: scanning ? 'dialog-picture scanning' : 'dialog-picture' }, picture(image, title, 900)),
      h('div', { class: 'dialog-body' },
        h('div', { class: 'dialog-head' }, h('h2', {}, title), iconButton('x', 'Close', closeDialog, { id: 'close-study' })),
        body)));
}

const allTraits = (d) => d.attributes?.length > 0 && [h('h3', {}, 'All its traits'), sawTable([...d.attributes.map((a) => [a.type, a.value]), ...(d.rarityRank ? [['Rarity rank', plain(d.rarityRank)]] : [])])];

function purchaseBlock(p) {
  const labels = { pull: 'Allowance used', buy: 'Purchase', deliver: 'Delivery', refund: 'Refund' };
  const links = Object.entries(p.transactions).filter(([, tx]) => tx);
  return h('div', { class: `purchase ${p.state}` },
    h('p', {}, PURCHASE[p.state] ?? p.state),
    links.length > 0 && h('p', { class: 'small links' }, links.map(([k, tx]) => (tx.startsWith('dry-run') ? h('span', {}, `${labels[k]} (simulated)`) : link(explorer('transaction', tx), labels[k])))));
}

const discarded = ({ data: d, at }) => dialog({
  title: nftName(d),
  image: d.image,
  body: [
    h('p', { class: 'small' }, `${d.priceHbar === null ? 'Sold in another token' : hbar(d.priceHbar)}, seen ${ago(at)}`),
    h('p', { class: 'verdict' }, icon('x', 16), 'Does not fit your order'),
    h('p', { class: 'headline' }, discardText(d)),
    h('h3', {}, 'What it checked'),
    checkList(discardChecks(d)),
    allTraits(d),
    h('p', { class: 'small' }, 'These checks are done in code, so it was not sent to the AI.'),
  ],
});

function study(s) {
  const r = s.result ?? {};
  const running = s.status === 'running';
  const steps = r.steps ?? [];
  const [kind, iconName, short] = outcome(s);
  const checks = decisionChecks(r.decision);
  const text = r.direct ? short : running ? 'Studying it now' : s.status === 'failed' ? 'Could not finish, it will try again' : r.decision?.buy ? 'Approved to buy' : decisionText(r.decision);
  return dialog({
    title: nftName(s),
    image: s.image,
    scanning: running,
    body: [
      h('p', { class: 'small' }, `${hbar(s.priceHbar)}, ${ago(s.createdAt)}`),
      h('p', { class: `verdict ${kind}` }, icon(iconName, 16), text),
      (r.headline || r.direct) && h('p', { class: 'headline' }, r.direct ? 'You had already decided, so meeting every condition was enough' : r.headline),
      r.valueLowHbar > 0 && valueScale(s.priceHbar, r.valueLowHbar, r.valueHighHbar),
      s.purchase && purchaseBlock(s.purchase),
      r.direct && [h('h3', {}, 'What it checked'), checkList(discardChecks(r)), allTraits(r)],
      r.reasoning?.length > 0 && [h('h3', {}, 'How it reasoned'), numbered(r.reasoning)],
      checks.length > 0 && [h('h3', {}, 'The final check'), checkList(checks)],
      steps.length > 0 && [h('h3', {}, running ? 'What it is looking up' : 'What it looked up'), h('ol', { class: 'lookups' }, steps.map((x) =>
        h('li', {}, h('h4', {}, `${TOOLS[x.tool] ?? x.tool}${x.input?.value ? `: ${readable(x.input.value)}` : ''}`), h('p', { class: 'soft' }, x.why), x.error ? h('p', { class: 'small' }, 'No data') : sawTable(x.saw))))],
      r.findings?.length > 0 && [h('h3', {}, 'What each thing told it'), r.findings.map((f) => h('div', { class: 'finding' }, h('h4', {}, f.source), h('p', { class: 'soft' }, f.fact), h('p', {}, f.meaning)))],
      r.risks?.length > 0 && [h('h3', {}, 'What could make it wrong'), h('ul', { class: 'risks' }, r.risks.map((x) => h('li', {}, x)))],
      !checks.length && r.confidencePercent !== undefined && h('p', { class: 'small' }, `Confidence in the estimate: ${r.confidencePercent} %`),
    ],
  });
}

/** The study, or the discarded listing, open on top of the page. */
export function openedDialog({ study: id, detail }) {
  if (!id || !detail) return null;
  const s = detail.studies.find((x) => x.id === id);
  if (s) return study(s);
  const e = detail.events.find((x) => x.id === id && x.type === 'listing_discarded');
  return e ? discarded(e) : null;
}
