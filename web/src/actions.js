import { del, get, patch, post, put } from './api.js';
import { hbar, nftName, took } from './format.js';
import { readPhoto } from './photos.js';
import { emptyComposer, render, state } from './store.js';

const MAX_PHOTOS = 4;
const focusField = () => document.getElementById('rule')?.focus({ preventScroll: true });

const wallet = () => import('./wallet.js');
const walletSettings = () => ({
  projectId: state.settings.walletConnectProjectId,
  network: state.settings.network,
  agentAccountId: state.settings.agentAccountId,
  sentxMarketAccount: state.settings.sentxMarketAccount,
});

/** Runs an action, blocks its button meanwhile and shows any error. */
export async function act(name, fn) {
  if (state.busy) return;
  state.busy = name;
  state.notice = null;
  render();
  try {
    await fn();
  } catch (err) {
    if (err.status === 401) return signOut();
    if (err.quiet) return;
    state.notice = { kind: 'error', text: walletError(err) };
  } finally {
    state.busy = null;
    render();
  }
}

function walletError(err) {
  let text = err?.message ?? String(err);
  // The wallet library packs the real reason inside a block of JSON.
  try {
    text = JSON.parse(text.slice(text.indexOf('{'))).txError.message ?? text;
  } catch {}
  return /reject|declin|USER_REJECT|closed/i.test(text) ? 'You cancelled it in the wallet. Nothing changed.' : text;
}

// ── Moving around ────────────────────────────────────────────────

export function go(view) {
  state.view = view;
  state.notice = null;
  render();
  if (view === 'nfts') loadNfts().catch((err) => ((state.notice = { kind: 'error', text: err.message }), render()));
  window.scrollTo(0, 0);
  if (view === 'chat') focusField();
}

export async function openOrder(id) {
  state.detail = await get(`/orders/${id}`);
  go('order');
}

/**
 * Changing an order goes back to the chat where it was agreed, with the order as it stands
 * ready to adjust. Confirming the new one ends the old one.
 */
export const changeOrder = (order) =>
  act('change', async () => {
    const { order: draft } = await post(`/orders/${order.id}/redraft`);
    if (order.chatId) await openChat(order.chatId, { quiet: true });
    if (state.composer.chatId !== order.chatId || !order.chatId) {
      state.composer = { ...emptyComposer(), conversation: [{ role: 'user', text: order.rule }] };
    }
    Object.assign(state.composer, { draft, mode: draft.spec.mode, replaces: order.id });
    await saveChat();
    go('chat');
  });

export function newChat(replaces = null, text = '') {
  state.composer = emptyComposer(replaces, text);
  remember(null);
  go('chat');
}

// ── Saved chats ──────────────────────────────────────────────────

const LAST_CHAT = 'sharkly-last-chat';
function remember(id) {
  try {
    if (id) localStorage.setItem(LAST_CHAT, id);
    else localStorage.removeItem(LAST_CHAT);
  } catch {}
}

const refreshChats = async () => (state.chats = (await get('/chats')).chats);

/** Keeps the conversation in the person's account after each answer. */
async function saveChat() {
  const c = state.composer;
  if (!c.conversation.length) return;
  c.chatId ??= crypto.randomUUID();
  const kept = await put(`/chats/${c.chatId}`, { conversation: c.conversation, draft: c.draft ? { order: c.draft, mode: c.mode } : null }).catch(() => null);
  if (!kept) return;
  remember(c.chatId);
  state.chats = [{ id: kept.id, title: kept.title, updatedAt: new Date().toISOString() }, ...state.chats.filter((x) => x.id !== kept.id)];
}

/** Opens a saved chat where it was left, with the same context for Sharkly. */
/** Something in this chat went through: it stays to read, and the next thing starts a new chat. */
async function closeChat(id = state.composer.chatId) {
  if (!id) return;
  await post(`/chats/${id}/close`).catch(() => {});
  if (state.composer.chatId === id) state.composer.closed = true;
}

export async function openChat(id, { quiet = false } = {}) {
  try {
    const chat = await get(`/chats/${id}`);
    // A draft that was confirmed or replaced since is not offered again.
    const saved = chat.draft?.order ?? null;
    const live = saved && (await get(`/orders/${saved.id}`).catch(() => null))?.order?.status === 'draft';
    state.composer = { ...emptyComposer(), chatId: chat.id, conversation: chat.conversation, draft: live ? saved : null, mode: live ? chat.draft.mode : null, closed: Boolean(chat.closed) };
    remember(chat.id);
    if (!quiet) go('chat');
  } catch (err) {
    remember(null);
    if (!quiet) {
      state.notice = { kind: 'error', text: err.message };
      await refreshChats().catch(() => {});
      render();
    }
  }
}

export const deleteChat = (id) =>
  act('delete-chat', async () => {
    await del(`/chats/${id}`);
    state.deletingChat = null;
    state.chats = state.chats.filter((x) => x.id !== id);
    if (state.composer.chatId === id) newChat();
  });

/** Saves the name the person gave a chat in the side. Null leaves it as it was. */
export async function renameChat(id, title) {
  if (state.renamingChat !== id) return;
  state.renamingChat = null;
  const chat = state.chats.find((x) => x.id === id);
  if (title !== null && chat && title.trim() !== chat.title) {
    chat.title = title.trim() || chat.title;
    render();
    const saved = await patch(`/chats/${id}`, { title }).catch(() => null);
    if (saved) chat.title = saved.title;
  }
  render();
}

export function openDialog(id) {
  state.study = id;
  render();
  document.getElementById('close-study')?.focus();
}
export function closeDialog() {
  state.study = null;
  render();
}

// ── Wallet ───────────────────────────────────────────────────────

export const signIn = () =>
  act('connect', async () => {
    const { connectAccount, signMessage } = await wallet();
    const accountId = await connectAccount(walletSettings());
    const { nonce, message } = await post('/auth/challenge', { accountId });
    const signatureMap = await signMessage(walletSettings(), accountId, message);
    await post('/auth/login', { nonce, signatureMap });
    await loadPanel();
  });

export async function signOut() {
  await post('/auth/logout').catch(() => {});
  await (await wallet().catch(() => null))?.disconnect(walletSettings());
  location.reload();
}

export const setAllowance = (amount) => act('allowance', () => applyAllowance(amount));

/** Sets the allowance in the wallet, with its end date, and waits for Hedera to show it. */
async function applyAllowance(amount) {
    const { approveAllowance } = await wallet();
    await approveAllowance(walletSettings(), state.me.accountId, amount);
    // The mirror node takes a few seconds to show it.
    for (let i = 0; i < 10; i++) {
      await new Promise((resolve) => setTimeout(resolve, 1500));
      await refreshMe();
      if (state.me.allowance?.remainingHbar === amount) break;
    }
    await post('/allowance/changed');
    state.editLimit = false;
    state.notice = { kind: 'ok', text: amount ? `Sharkly can now spend up to ${hbar(amount)}.` : 'Permission revoked. Sharkly cannot spend anything.' };
    // A new limit with no end date gets one, in a second signature.
    if (amount && !state.me.allowance?.endsAt) await signEnd(`Sharkly can now spend up to ${hbar(amount)}.`);
}

/** Signs the scheduled transaction that sets the limit to zero, and waits for Hedera to show it. */
async function signEnd(before = '') {
  const { scheduleEnd } = await wallet();
  try {
    await scheduleEnd(walletSettings(), state.me.accountId);
  } catch (err) {
    state.notice = { kind: 'error', text: `${before} The end date was not set: ${walletError(err)}`.trim() };
    return;
  }
  for (let i = 0; i < 10 && !state.me.allowance?.endsAt; i++) {
    await new Promise((resolve) => setTimeout(resolve, 1500));
    await refreshMe();
  }
  const ends = state.me.allowance?.endsAt;
  state.notice = { kind: 'ok', text: `${before} ${ends ? `Hedera will end the limit by itself on ${new Date(ends).toLocaleDateString('en', { day: 'numeric', month: 'long' })}.` : 'The end date is on its way to Hedera.'}`.trim() };
}

export const setEnd = () => act('end', () => signEnd());

// ── Selling from the wallet ──────────────────────────────────────

export const nftKey = (n) => `${n.token}/${n.serial}`;

export async function loadNfts() {
  state.nfts = (await get('/my-nfts')).nfts;
  render();
  // Pictures come one by one: one per collection first, for its header, then the ones on screen.
  const firsts = [...new Map([...state.nfts].reverse().map((n) => [n.token, n])).values()];
  const order = [...new Set([...firsts.filter((n) => !n.cover), ...state.nfts.slice(0, 60)])];
  for (const n of order) {
    if (state.nftInfo[nftKey(n)]) continue;
    state.nftInfo[nftKey(n)] = await get(`/nft?token=${n.token}&serial=${n.serial}`).catch(() => ({}));
    if (state.view === 'nfts') render();
  }
}

/** Signs the sale the chat proposed without leaving the chat, and remembers on the message that it is done. */
export const sellFromChat = (sale) =>
  sellNft(sale, sale.action ?? 'list', sale.priceHbar, () => { sale.done = true; saveChat().then(() => closeChat()); });

/** Several sales from one message, one after another. It stops at the first one that fails or is left unsigned. */
export const sellAllFromChat = (sales) =>
  act('sell', async () => {
    const left = sales.filter((x) => !x.done && (x.action === 'unlist' || x.priceHbar));
    // Several of one collection that SentX cannot move yet: one signature for the collection.
    const tokens = [...new Set(left.filter((x) => x.action !== 'unlist' && !x.collectionApproved).map((x) => x.token))]
      .filter((t) => left.filter((x) => x.token === t && x.action !== 'unlist').length > 1);
    for (const token of tokens) {
      const name = left.find((x) => x.token === token).collection;
      state.notice = { kind: 'ok', text: `Sign once in your wallet so SentX can list your ${name}, instead of once for each one` };
      render();
      const { approveCollection } = await wallet();
      await approveCollection(walletSettings(), state.me.accountId, token);
      for (let i = 0; i < 15 && !(await get(`/collection-approved?token=${token}`)).approved; i++) await new Promise((r) => setTimeout(r, 2000));
      for (const x of left) if (x.token === token) x.collectionApproved = true;
    }
    for (const [i, sale] of left.entries()) {
      state.notice = { kind: 'ok', text: `${i + 1} of ${left.length}: ${sale.collection} #${sale.serial}` };
      render();
      await oneSale(sale, sale.action ?? 'list', sale.priceHbar);
      sale.done = true;
      await saveChat();
    }
    await saveChat();
    await closeChat();
    const listed = left.filter((x) => x.action !== 'unlist').length;
    state.notice = { kind: 'ok', text: listed ? `${listed} for sale on SentX. They stay in your wallet until someone buys them.` : `${left.length} no longer for sale.` };
    state.nfts = null;
  });

/** Writes a signed send down once Hedera shows it, and marks its cards as done. */
async function recordSend(txId, batch) {
  const { how, at, memo } = batch[0];
  const items = batch.map(({ token, serial, to }) => ({ token, serial, to }));
  await post('/sends/record', { txId, how, at, memo, items });
  for (const c of batch) c.done = true;
  await saveChat();
}

/**
 * Sends the NFTs the chat proposed, from the person's wallet. Those that go the same way on the
 * same date travel together, ten per signature, and each is written down once Hedera shows it.
 */
export const sendFromChat = (cards) =>
  act('send', async () => {
    if (state.settings.dryRun) throw new Error('This is a simulation, so nothing leaves your wallet.');
    const left = cards.filter((c) => !c.done && !c.problem);
    // Signed before but not written down yet (Hedera was slow): check those, never sign them again.
    const signed = new Map();
    for (const c of left.filter((x) => x.tx)) signed.set(c.tx, [...(signed.get(c.tx) ?? []), c]);
    for (const [txId, batch] of signed) {
      state.notice = { kind: 'ok', text: 'Checking a send you already signed' };
      render();
      await recordSend(txId, batch);
    }
    const groups = new Map();
    for (const c of left.filter((x) => !x.tx)) {
      const key = `${c.how}|${c.at ?? ''}|${c.memo ?? ''}`;
      groups.set(key, [...(groups.get(key) ?? []), c]);
    }
    const batches = [...groups.values()].flatMap((g) => Array.from({ length: Math.ceil(g.length / 10) }, (_, i) => g.slice(i * 10, i * 10 + 10)));
    const { sendNfts } = await wallet();
    for (const [i, batch] of batches.entries()) {
      const { how, at, memo } = batch[0];
      state.notice = { kind: 'ok', text: batches.length > 1 ? `Signature ${i + 1} of ${batches.length}: ${batch.length} NFT${batch.length > 1 ? 's' : ''}` : 'Sign it in your wallet' };
      render();
      const items = batch.map(({ token, serial, to }) => ({ token, serial, to }));
      const txId = await sendNfts(walletSettings(), state.me.accountId, { items, how, at, memo });
      // Kept at once, so a slow answer from Hedera never leads to signing the same send twice.
      for (const c of batch) c.tx = txId;
      await saveChat();
      await recordSend(txId, batch);
    }
    const airdrops = left.filter((c) => c.how === 'airdrop' && !c.receiverReady).length;
    const later = left.filter((c) => c.how === 'scheduled').length;
    state.notice = {
      kind: 'ok',
      text: [
        left.length - later - airdrops && `${left.length - later - airdrops} sent`,
        airdrops && `${airdrops} waiting for the receiver to accept the airdrop`,
        later && `${later} scheduled on Hedera`,
      ].filter(Boolean).join(', ') + '.',
    };
    await closeChat();
    state.nfts = null;
  });

export function openNft(n) {
  state.sellPrice = null;
  state.selling = state.selling === nftKey(n) ? null : nftKey(n);
  state.notice = null;
  render();
  document.getElementById('sell-price')?.focus();
  const key = nftKey(n);
  if (state.selling === key && !(key in state.nftOffers)) {
    get(`/offers?token=${n.token}&serial=${n.serial}`)
      .then((r) => { state.nftOffers[key] = r.offers; })
      .catch(() => { state.nftOffers[key] = null; })
      .finally(() => { if (state.view === 'nfts' && state.selling === key) render(); });
  }
}

/**
 * One listing or one unlisting. SentX does not change the price of a listed NFT, so a new
 * price takes it off sale first. With a permission over the whole collection nothing is signed.
 */
async function oneSale(n, action, priceHbar) {
  if (action === 'list' && n.listed) {
    await oneSale(n, 'unlist');
    n.listed = false;
  }
  const prepared = await post('/listings', { action, token: n.token, serial: n.serial, priceHbar });
  // The collection is already approved for SentX: first without a signature, which saves its fee.
  if (!prepared.skip && prepared.approvedForAll) {
    const tried = await post(`/listings/${prepared.id}/confirm`, { txId: null });
    if (!tried.needsSignature) {
      n.listed = action === 'list';
      return;
    }
  }
  let txId = null;
  if (!prepared.skip) {
    const { sendPrepared } = await wallet();
    txId = await sendPrepared(walletSettings(), state.me.accountId, prepared.bytes);
  }
  await post(`/listings/${prepared.id}/confirm`, { txId });
  n.listed = action === 'list';
}

/** Lists the NFT on SentX at this price, or takes it down. The wallet signs, and SentX hears once Hedera shows it. */
export const sellNft = (n, action, priceHbar, done) =>
  act(action === 'list' ? 'sell' : 'unsell', async () => {
    await oneSale(n, action, priceHbar);
    const name = `${n.collection} #${n.serial}`;
    state.notice = { kind: 'ok', text: action === 'list' ? `${name} is for sale on SentX at ${hbar(priceHbar)}. It stays in your wallet until someone buys it.` : `${name} is no longer for sale.` };
    done?.();
    if (state.view === 'nfts') state.nfts = (await get('/my-nfts')).nfts;
    else state.nfts = null;
  });

export const stopEverything = () =>
  act('stop', async () => {
    await post('/stop');
    await refreshMe();
    state.notice = {
      kind: 'ok',
      text: state.me.allowance?.remainingHbar ? 'Sharkly stopped. To also remove its permission on Hedera, open Wallet and limit and press Revoke.' : 'Sharkly stopped.',
    };
  });

export const startAgain = () =>
  act('start', async () => {
    await post('/start');
    await refreshMe();
  });

export const checkHistory = () =>
  act('verify', async () => {
    const r = await get('/audit/verify');
    state.notice = !r.available
      ? { kind: 'ok', text: 'There is nothing on Hedera to compare yet.' }
      : r.found === r.published && r.chainIntact
        ? { kind: 'ok', text: `All ${r.published} entries of your history are on Hedera, in order and unaltered.` }
        : { kind: 'error', text: `Found ${r.found} of ${r.published} entries on Hedera${r.chainIntact ? '' : ', and the sequence has a gap'}. The latest ones can take a few seconds.` };
  });

// ── Chat ─────────────────────────────────────────────────────────

export async function attach(files) {
  const c = state.composer;
  const used = c.conversation.flatMap((m) => m.images ?? []).length;
  c.error = null;
  try {
    for (const file of files) {
      if (used + c.photos.length >= MAX_PHOTOS) throw new Error(`A conversation can have ${MAX_PHOTOS} photos. Start a new one to use others.`);
      c.photos.push(await readPhoto(file));
    }
  } catch (err) {
    c.error = err.message;
  }
  render();
  focusField();
}

export async function send(text) {
  const c = state.composer;
  const images = c.photos;
  if ((!text.trim() && !images.length) || c.busy) return;
  Object.assign(c, { busy: true, since: Date.now(), error: null, text: '', photos: [], steps: [] });
  c.conversation.push({ role: 'user', text: text.trim(), ...(images.length ? { images } : {}) });
  render();
  try {
    const sent = c.conversation.map(({ role, text: words, images: pictures }) => ({ role, text: words, ...(pictures ? { images: pictures } : {}) }));
    const timeZone = Intl.DateTimeFormat().resolvedOptions().timeZone;
    c.chatId ??= crypto.randomUUID();
    const ask = () => post('/orders/interpret', { conversation: sent, timeZone, chatId: c.chatId });
    const result = await ask().catch(async (err) => {
      if (err.code !== 'pay_in_wallet') throw err;
      // No limit to take the fee from: the wallet pays it as a plain transfer, then Sharkly reads.
      c.paying = true;
      render();
      try {
        // Kept at once, so a slow answer from Hedera never leads to paying twice.
        if (!c.feeTx) {
          const { payAgent } = await wallet();
          c.feeTx = await payAgent(walletSettings(), state.me.accountId, state.settings.chatFeeHbar, 'Sharkly chat fee: running costs');
        }
        await post(`/chats/${c.chatId}/fee`, { txId: c.feeTx });
      } finally {
        c.paying = false;
      }
      c.charged = state.settings.chatFeeHbar;
      render();
      return ask();
    });
    // The server sends the lookups without times; the ones seen live carry them.
    const steps = (result.steps ?? []).map((x, i) => ({ ...x, ms: c.steps[i]?.ms }));
    c.conversation.push({ role: 'assistant', text: result.message, photos: result.photos ?? [], steps, thoughtMs: Date.now() - c.since, choices: result.choices, suggested: result.suggested, reasoning: result.reasoning ?? [], sales: result.status === 'sell' ? result.sales ?? [] : null, sends: result.status === 'send' ? result.sends ?? [] : null });
    if (Number.isFinite(result.aiShare)) state.me.aiShare = result.aiShare;
    if (result.charged) c.charged = result.charged;
    c.draft = result.status === 'ready' ? result.order : null;
    c.mode = c.draft?.spec.mode ?? null;
    await saveChat();
  } catch (err) {
    c.conversation.pop();
    Object.assign(c, { error: err.message, text, photos: images });
  } finally {
    c.busy = false;
    render();
    focusField();
  }
}

/** A tap on one of Sharkly's answers sends it as the person's reply. */
export function answerChoice(m, text) {
  m.answered = true;
  return send(text);
}

export function suggest(text) {
  state.composer.text = text;
  render();
  const field = document.getElementById('rule');
  field.focus();
  field.setSelectionRange(field.value.length, field.value.length);
}

export const confirmDraft = () =>
  act('confirm', async () => {
    await associateIfNeeded();
    await startDraft();
  });

/** When the allowance is short: the wallet approves the new one (and its end date), then the order starts. */
export const approveAndConfirm = (amount) =>
  act('confirm', async () => {
    await associateIfNeeded();
    await applyAllowance(amount);
    await startDraft();
  });

/** Hedera only delivers an NFT to a wallet associated with its collection, so that comes first. */
async function associateIfNeeded() {
  const { draft } = state.composer;
  if (!draft?.needsAssociation || state.settings.dryRun) return;
  const { token, collection } = draft.spec;
  state.notice = { kind: 'ok', text: `Approve in your wallet the association with ${collection}, so it can receive the NFT` };
  render();
  const { associateToken } = await wallet();
  await associateToken(walletSettings(), state.me.accountId, token);
  for (let i = 0; i < 15 && !(await get(`/associated?token=${token}`)).associated; i++) await new Promise((r) => setTimeout(r, 2000));
  draft.needsAssociation = false;
}

async function startDraft() {
    const { draft, mode, replaces } = state.composer;
    const { order } = await post(`/orders/${draft.id}/confirm`, { mode, chatId: state.composer.chatId, ...(replaces ? { replaces } : {}) });
    // The chat stays saved, without the order it already turned into.
    state.composer.draft = null;
    await saveChat();
    await closeChat();
    remember(null);
    state.composer = emptyComposer();
    await refreshOrders();
    await openOrder(order.id);
}

export const orderAction = (order, action) =>
  act(action, async () => {
    await post(`/orders/${order.id}/${action}`);
    await Promise.all([refreshOrders(), refreshDetail()]);
  });

export const deleteOrder = (order) =>
  act('delete', async () => {
    await post(`/orders/${order.id}/delete`);
    state.deleting = null;
    await refreshOrders();
    if (state.detail?.order.id !== order.id) return;
    state.detail = null;
    if (state.view === 'order') state.view = 'chat';
  });

// ── Data ─────────────────────────────────────────────────────────

const refreshMe = async () => (state.me = await get('/me'));
const refreshOrders = async () => (state.orders = (await get('/orders')).orders);
const refreshWatch = async () => (state.watch = await get('/watch'));
async function refreshDetail() {
  if (state.detail) state.detail = await get(`/orders/${state.detail.order.id}`).catch(() => state.detail);
}

export async function loadPanel() {
  await Promise.all([refreshMe(), refreshOrders(), refreshWatch(), refreshChats().catch(() => {})]);
  state.composer ??= emptyComposer();
  let last = null;
  try { last = localStorage.getItem(LAST_CHAT); } catch {}
  if (last && !state.composer.conversation.length) await openChat(last, { quiet: true });
  const open = state.orders.find((o) => o.status === 'active');
  if (open) {
    state.detail = await get(`/orders/${open.id}`);
    state.view = 'order';
  }
  openLive();
}

const STUDYING = {
  get_nft: 'reading its traits and past sales',
  get_recent_sales: 'reading the latest sales',
  get_trait_market: 'comparing NFTs with the same trait',
  get_listing_depth: 'looking at similar listings',
  get_collection_trend: 'looking at the trend of the collection',
};

/** What the agent is doing this second, from the events it sends. */
function follow({ orderId, studyId, type, data }) {
  const doing = (text) => (state.doing = { orderId, studyId, text });
  if (type === 'study_started') {
    state.doing = null;
    doing(`Studying ${nftName(data)} at ${hbar(data.priceHbar)}`).nft = nftName(data);
  } else if (type === 'study_step') {
    const nft = state.doing?.studyId === studyId ? state.doing.nft : null;
    doing(`Studying ${nft ?? 'an NFT'}: ${STUDYING[data.tool] ?? 'checking the market'}`).nft = nft;
  } else if (type === 'match') doing(`Buying ${nftName(data)} at ${hbar(data.priceHbar)}`);
  else if (type === 'study' && data.decision?.buy) doing(`Buying ${nftName(data)} at ${hbar(data.priceHbar)}`);
  else if (type === 'nft_bought') doing('Sending the NFT to your wallet');
  else if (['study', 'study_failed', 'nft_delivered', 'refunded', 'purchase_failed', 'purchase_cancelled'].includes(type)) state.doing = null;
}

let live;
let refreshTimer;
function openLive() {
  live?.close();
  live = new EventSource('/api/live');
  const on = (name, fn) => live.addEventListener(name, (e) => fn(JSON.parse(e.data)));
  const refreshSoon = () => {
    clearTimeout(refreshTimer);
    refreshTimer = setTimeout(async () => {
      await Promise.all([refreshMe(), refreshOrders(), refreshDetail()]).catch(() => {});
      render();
    }, 400);
  };
  for (const name of ['live', 'event']) on(name, (message) => { follow(message); refreshSoon(); });
  on('published', refreshSoon);
  on('checking', () => {
    state.checking = true;
    showPulse();
  });
  on('checked', ({ at, fresh }) => {
    state.checking = false;
    const w = state.watch;
    w.lastAt = at;
    const hour = Math.floor(at / 3_600_000) * 3_600_000;
    if (w.hours.at(-1).hour !== hour) w.hours = [...w.hours.slice(1), { hour, checks: 0, events: 0 }];
    w.hours.at(-1).checks++;
    w.hours.at(-1).events += fresh.length;
    if (!w.recent.length) refreshWatch().then(render, () => {});
    w.recent = [...fresh.map((e) => ({ ...e, readAt: at })), ...w.recent].slice(0, 40);
    if (fresh.length && state.view === 'live') render();
    else showPulse();
  });
  on('reading', (step) => {
    const c = state.composer;
    if (!c?.busy) return;
    c.steps.push({ ...step, at: Date.now(), ms: Date.now() - (c.steps.at(-1)?.at ?? c.since) });
    render();
  });
}

// ── The only parts of the page that change every second ──────────

/** [kind, text] of the agent right now. */
export function pulse() {
  const { me, watch, doing, checking } = state;
  if (me.stopped) return ['off', 'Stopped by you'];
  const late = Date.now() - watch.lastAt > watch.everyMs * 4 + 20_000;
  if (!watch.lastAt) return ['busy', 'Starting, about to read SentX'];
  if (late) return ['late', 'No news from the agent, trying to reconnect'];
  if (doing) return ['busy', doing.text];
  if (checking) return ['busy', 'Reading SentX now'];
  const seconds = Math.max(0, Math.ceil((watch.lastAt + watch.everyMs - Date.now()) / 1000));
  return ['on', seconds ? `Watching SentX, next look in ${seconds} s` : 'Reading SentX now'];
}

export function showPulse() {
  if (state.me && state.watch) {
    const [kind, text] = pulse();
    for (const el of document.querySelectorAll('[data-pulse]')) {
      el.dataset.pulse = kind;
      el.querySelector('[data-pulse-text]').textContent = text;
    }
    const now = state.watch.hours.at(-1);
    for (const el of document.querySelectorAll('[data-count="checks"]')) el.textContent = String(state.watch.hours.reduce((n, h) => n + h.checks, 0).toLocaleString('en'));
    for (const el of document.querySelectorAll('[data-hour="now"]')) el.style.height = `${barHeight(now.checks)}%`;
  }
  const c = state.composer;
  const timer = document.getElementById('thinking-time');
  if (timer && c?.busy) timer.textContent = took(Date.now() - c.since);
  for (const el of document.querySelectorAll('[data-since]')) el.textContent = took(Date.now() - Number(el.dataset.since));
}
/** An hour without a pause fills the bar. */
export const barHeight = (checks) => (checks ? Math.max(6, Math.min(100, (100 * checks) / (3_600_000 / state.watch.everyMs))) : 0);
setInterval(showPulse, 1000);
