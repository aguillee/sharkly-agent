// What the page knows. Views read it, actions change it, and render() redraws.

export const state = {
  settings: null,
  me: null,
  orders: [],
  watch: null, // what the agent has been looking at
  detail: null, // { order, studies, events } of the open order
  view: 'chat', // chat, live, order or account
  composer: null, // see emptyComposer
  collections: [],
  study: null, // id of the study open on top of the page
  doing: null, // what the agent is doing this second: { orderId, text }
  checking: false,
  editLimit: false,
  deleting: null, // id of the order about to be deleted
  chats: [], // saved conversations, latest first: { id, title, updatedAt }
  showFinished: false,
  totals: null, // what Sharkly has done for everyone, from /totals // the folded list of finished orders in the sidebar
  renameText: null, // what the person has typed so far while renaming a chat
  deletingChat: null, // id of the chat about to be deleted
  renamingChat: null, // id of the chat being renamed
  nftFolded: new Set(), // collections folded in Your NFTs
  nftQuery: '', // what the person typed in the search of Your NFTs
  nfts: null, // what is in the wallet, in collections that trade on SentX
  nftOffers: {}, // open offers that would buy each NFT now, highest first
  nftInfo: {}, // name and picture of each NFT, filled in one by one
  selling: null, // "token/serial" open to sell
  sellPrice: null, // the price agreed in the chat, if it came from there
  notice: null,
  busy: null,
};

export const emptyComposer = (replaces = null, text = '') => ({
  chatId: null, // the saved chat this conversation belongs to
  closed: false, // something went through here, so it takes no more messages
  charged: 0, // the HBAR this chat paid the agent when it started
  conversation: [], // { role, text, images?, photos?, steps?, reasoning? }
  draft: null,
  mode: null, // who decides in the draft: direct or study
  replaces,
  text,
  photos: [], // attached, not sent yet
  steps: [], // what Sharkly is looking up
  since: null, // when the question was sent
  busy: false,
  error: null,
});

let draw = () => {};
export const setRender = (fn) => (draw = fn);
export const render = () => draw();
