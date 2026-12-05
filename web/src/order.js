import { changeOrder, deleteOrder, openDialog, orderAction } from './actions.js';
import { ago, decisionChecks, decisionText, discardChecks, discardText, eventText, hbar, nftName, plain, PURCHASE, scanText, time, TOOLS, WAITING } from './format.js';
import { marketNow } from './live.js';
import { state } from './store.js';
import { button, checkList, coverOf, explorer, facts, foldable, h, icon, link, notice, numbered, picture, pulseLine, spotlight, thinkingDots, titleOf, took, understanding } from './ui.js';

const STATUS = { active: 'Hunting', paused: 'Paused', completed: 'Completed', expired: 'Ended', cancelled: 'Cancelled' };
export function statusOf(order) {
  if (order.status !== 'active') return [order.status, STATUS[order.status]];
  if (state.me.stopped) return ['waiting', 'Stopped'];
  if (order.spec?.startsAt && order.spec.startsAt > Date.now()) return ['waiting', `Starts ${time(order.spec.startsAt)}`];
  return order.waitingFor ? ['waiting', 'Waiting'] : ['active', STATUS.active];
}

export function valueScale(price, low, high) {
  const max = Math.max(price, high) * 1.15;
  const at = (n) => `${Math.min(100, (100 * n) / max).toFixed(1)}%`;
  return h('div', { class: 'scale', role: 'img', 'aria-label': `Price ${hbar(price)}. Estimated value between ${hbar(low)} and ${hbar(high)}.` },
    h('div', { class: 'scale-track' },
      h('div', { class: 'scale-range', style: `left:${at(low)};width:${((100 * (high - low)) / max).toFixed(1)}%` }),
      h('div', { class: 'scale-price', style: `left:${at(price)}` })),
    h('p', { class: 'small' }, `Worth ${plain(low)} to ${hbar(high)}`));
}

/** [class, icon, short text] */
export function outcome(s) {
  if (s.purchase?.state === 'delivered') return ['good', 'check', 'Bought'];
  if (s.purchase && !['failed', 'refunded'].includes(s.purchase.state)) return ['busy', 'search', 'Buying'];
  if (s.purchase) return [s.purchase.state === 'refunded' ? 'warn' : '', 'x', 'Not bought'];
  if (s.status === 'running') return ['busy', 'search', 'Studying'];
  if (s.status === 'failed') return ['warn', 'x', 'Will try again'];
  return s.result?.decision?.buy ? ['good', 'check', 'Approved'] : ['', 'x', 'Not bought'];
}

const verdict = ([kind, iconName, text]) => h('p', { class: `verdict ${kind}` }, icon(iconName, 16), text);

const row = ({ id, image, scanning, title, text, middle, price, result }) =>
  h('li', {}, h('button', { type: 'button', class: 'seen', onClick: () => openDialog(id) },
    h('span', { class: scanning ? 'seen-picture scanning' : 'seen-picture' }, picture(image, '', 320)),
    h('span', { class: 'seen-text' }, h('span', { class: 'seen-name' }, title), h('span', { class: 'small' }, text)),
    h('span', { class: 'seen-middle' }, middle),
    h('span', { class: 'seen-end' }, h('span', { class: 'seen-price' }, price), verdict(result))));

function studyRow(s) {
  const r = s.result ?? {};
  const running = s.status === 'running';
  const step = r.steps?.at(-1);
  return row({
    id: s.id, image: s.image, scanning: running, title: nftName(s), price: hbar(s.priceHbar), result: outcome(s),
    text: running ? (step?.why || (step ? TOOLS[step.tool] : 'Starting')) : r.direct ? 'It meets every condition of your order' : r.headline ?? ago(s.createdAt),
    middle: !running && r.valueLowHbar > 0 ? [valueScale(s.priceHbar, r.valueLowHbar, r.valueHighHbar)] : s.purchase && h('span', { class: 'small' }, PURCHASE[s.purchase.state]),
  });
}

const discardedRow = ({ id, data: d }) =>
  row({ id, image: d.image, title: nftName(d), text: discardText(d), price: d.priceHbar === null ? 'Not in HBAR' : hbar(d.priceHbar), result: ['', 'x', 'Does not fit'] });

/** Everything else an entry knows, below its title. */
function eventExtra(e) {
  const { data: d } = e;
  switch (e.type) {
    case 'rule_confirmed':
      return d.order && foldable(`e${e.id}`, 'The order you confirmed', facts(d.order));
    case 'scan':
      return d.cheapest?.length > 0 && h('ul', { class: 'thumbs' }, d.cheapest.map((x) =>
        h('li', {}, picture(x.image, '', 160), h('div', {}, h('p', {}, nftName(x)), h('p', { class: 'small' }, `${hbar(x.priceHbar)}, ${scanText(x.result)}`)))));
    case 'match':
      return foldable(`e${e.id}`, 'What it checked', checkList(discardChecks(d)));
    case 'study': {
      const checks = decisionChecks(d.decision);
      return [
        d.valueLowHbar > 0 && h('p', { class: 'small' }, `Estimated value ${plain(d.valueLowHbar)} to ${hbar(d.valueHighHbar)}, ${d.confidencePercent} % sure`),
        !d.decision?.buy && h('p', { class: 'small warn-text' }, decisionText(d.decision)),
        foldable(`e${e.id}`, 'How it decided', [d.reasoning?.length > 0 && numbered(d.reasoning), checks.length > 0 && checkList(checks)]),
        button('Open the full study', () => openDialog(e.studyId), { kind: 'quiet inline-button' }),
      ];
    }
    case 'listing_discarded':
      return foldable(`e${e.id}`, 'What it checked', checkList(discardChecks(d)));
    default:
      return null;
  }
}

const timeline = (events) =>
  h('ol', { class: 'timeline' }, events.map((e) => {
    const [title, detail] = eventText(e);
    return h('li', {},
      h('time', { datetime: new Date(e.at).toISOString() }, time(e.at)),
      h('div', {},
        h('p', { class: 'event-title' }, title),
        detail && h('p', { class: 'soft' }, detail),
        eventExtra(e),
        h('p', { class: 'small' }, !e.hcs ? 'Waiting to be recorded on Hedera' : e.hcs.txId.startsWith('dry-run') ? 'Recorded (simulated)' : link(explorer('transaction', e.hcs.txId), `Encrypted on Hedera, message ${e.hcs.sequence}`))));
  }));

function sheet(order) {
  const { spec } = order;
  const { image, trait } = coverOf(spec);
  const live = ['active', 'paused'].includes(order.status);
  const hunting = order.status === 'active' && !state.me.stopped && !order.waitingFor;
  return h('aside', { class: 'sheet', 'aria-label': 'The order' },
    h('div', { class: hunting && !trait ? 'sheet-cover scanning' : 'sheet-cover' }, spotlight(image, trait, titleOf(spec), 800)),
    live && h('div', { class: 'row' },
      order.status === 'active' ? button('Pause', () => orderAction(order, 'pause'), { name: 'pause', iconName: 'pause' }) : button('Resume', () => orderAction(order, 'resume'), { kind: 'primary', name: 'resume', iconName: 'play' }),
      button('Change', () => changeOrder(order), { name: 'change', iconName: 'pencil' }),
      button('Cancel', () => orderAction(order, 'cancel'), { kind: 'quiet', name: 'cancel' })),
    !live && h('div', { class: 'row' }, button('Delete from my list', () => deleteOrder(order), { name: 'delete', iconName: 'trash' })),
    facts(spec),
    spec.understanding && foldable(`u${order.id}`, 'How it understood you', [h('p', {}, spec.understanding.message), understanding(spec.understanding)]));
}

/**
 * The NFTs the order asked for, one slot each: filled with the picture of what it bought,
 * pulsing while one is being bought, and empty until then.
 */
function slots(order, studies) {
  const bought = studies.filter((s) => s.purchase?.state === 'delivered');
  const buying = studies.filter((s) => s.purchase && !['delivered', 'failed', 'refunded'].includes(s.purchase.state));
  const before = order.spec.alreadyBought ?? 0;
  const n = Math.max(order.spec.quantity, before + bought.length);
  return h('ol', { class: 'slots', 'aria-label': `${before + bought.length} of ${order.spec.quantity} bought` },
    Array.from({ length: n }, (_, i) => {
      if (i < before) return h('li', { class: 'slot got', title: 'Bought by the order this one replaced' }, icon('check', 16));
      const got = bought[i - before];
      if (got) return h('li', { class: 'slot got' }, h('button', { type: 'button', title: nftName(got), onClick: () => openDialog(got.id) }, picture(got.image, '', 160)));
      const now = buying[i - before - bought.length];
      if (now) return h('li', { class: 'slot buying', title: `Buying ${nftName(now)}` }, picture(now.image, '', 160));
      return h('li', { class: 'slot' }, h('span', {}, String(i + 1)));
    }));
}

/** The figures of the order as small tiles: a label and a number each. */
function tiles(order) {
  const tile = (label, value) => h('div', { class: 'tile' }, h('span', { class: 'small' }, label), h('span', { class: 'tile-figure' }, value));
  const got = order.bought + (order.spec.alreadyBought ?? 0);
  return h('div', { class: 'tiles' },
    tile('Bought', `${got} of ${order.spec.quantity}`),
    tile('Spent', order.spentHbar ? hbar(order.spentHbar) : '0 HBAR'),
    order.spec.mode !== 'direct' && tile('Studied', plain(order.studied)),
    tile('Market read', `${plain(order.movements)} ${order.movements === 1 ? 'move' : 'moves'}`));
}

/**
 * Each NFT being studied is an agent of its own, so several run at once. They show as a
 * run list: the ones still going with what they are looking at and a live clock, and the
 * ones that just finished with what they decided and how long it took.
 */
function agents(studies) {
  const recent = Date.now() - 15 * 60_000;
  const list = studies.filter((s) => s.status === 'running' || (s.result?.finishedAt ?? s.createdAt) > recent).slice(0, 6);
  if (!list.length) return null;
  const running = list.filter((s) => s.status === 'running').length;
  const rowOf = (s) => {
    const r = s.result ?? {};
    const live = s.status === 'running';
    const step = r.steps?.at(-1);
    const [kind, , said] = outcome(s);
    return h('li', {}, h('button', { type: 'button', class: 'agent-row', onClick: () => openDialog(s.id) },
      live ? h('span', { class: 'run-mark live' }) : h('span', { class: `run-mark done ${kind}` }, icon(kind === 'good' ? 'check' : 'x', 12)),
      picture(s.image, '', 80),
      h('span', { class: 'agent-text' }, h('span', { class: 'run-name' }, nftName(s)),
        h('span', { class: 'small' }, live ? step?.why || (step ? TOOLS[step.tool] : 'Starting') : r.headline ?? said)),
      live
        ? h('span', { class: 'run-time', 'data-since': s.createdAt }, took(Date.now() - s.createdAt))
        : h('span', { class: 'run-time' }, r.finishedAt ? took(r.finishedAt - s.createdAt) : '')));
  };
  return h('section', { class: 'agents' },
    h('div', { class: 'run-head' },
      running ? thinkingDots() : icon('check', 14),
      h('span', { class: running ? 'shimmer' : '' }, running ? `${running} ${running === 1 ? 'agent' : 'agents'} studying` : 'Studied in the last minutes')),
    h('ul', {}, list.map(rowOf)));
}

export function orderView() {
  const { order, studies, events } = state.detail;
  const { spec } = order;
  const live = ['active', 'paused'].includes(order.status);
  const hunting = order.status === 'active' && !state.me.stopped && !order.waitingFor;
  const [kind, text] = statusOf(order);
  const seen = [
    ...studies.map((s) => ({ at: s.createdAt, row: studyRow(s) })),
    ...events.filter((e) => e.type === 'listing_discarded').map((e) => ({ at: e.at, row: discardedRow(e) })),
  ].sort((a, b) => b.at - a.at);
  return h('main', { class: 'page order-page' },
    h('div', { class: 'order-main' },
      h('header', { class: 'page-head' },
        h('p', { class: `status ${kind}` }, text),
        h('h1', {}, titleOf(spec)),
        h('blockquote', {}, order.rule),
        hunting && pulseLine(),
        hunting && h('p', { class: 'small' }, marketNow(order))),
      h('section', { class: 'progress' }, slots(order, studies), tiles(order)),
      agents(studies),
      order.waitingFor && h('p', { class: 'notice warn' }, WAITING[order.waitingFor] ?? order.waitingFor),
      notice(),
      h('section', {},
        h('h2', {}, 'NFTs it has seen'),
        seen.length === 0
          ? h('p', { class: 'nothing' }, live ? 'Nothing new for sale yet. Each NFT of this collection that goes on sale will appear here, with what Sharkly did and why.' : 'No NFT fitted this order')
          : h('ul', { class: 'seen-list' }, seen.map((x) => x.row))),
      h('section', {}, h('h2', {}, 'Activity'), timeline(events))),
    sheet(order));
}
