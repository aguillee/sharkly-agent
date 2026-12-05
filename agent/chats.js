// The conversations of each person, kept so they can come back to one and carry on
// with the same context. Sharkly always reads the whole conversation, so keeping it is enough.

const MAX_BYTES = 8 * 1024 * 1024;
const MAX_KEPT = 100;
const ID = /^[0-9a-f-]{36}$/;

export class ChatError extends Error {
  constructor(message, status = 400) {
    super(message);
    this.status = status;
    this.shown = true;
  }
}

/** The first thing the person wrote, short, or a word for a photo. */
export function titleOf(conversation) {
  const first = conversation.find((m) => m.role === 'user');
  const text = (first?.text ?? '').replace(/\s+/g, ' ').trim();
  if (!text) return first?.images?.length ? 'A photo' : 'New chat';
  return text.length > 60 ? `${text.slice(0, 57).trimEnd()}…` : text;
}

export function createChats({ db, now = Date.now }) {
  const list = (accountId) =>
    db.all('SELECT id, title, updated_at FROM chats WHERE account_id = ? ORDER BY updated_at DESC LIMIT 40', accountId)
      .map((c) => ({ id: c.id, title: c.title, updatedAt: new Date(c.updated_at).toISOString() }));

  function get(accountId, id) {
    const row = db.get('SELECT * FROM chats WHERE id = ? AND account_id = ?', id, accountId);
    if (!row) throw new ChatError('That chat is not here any more.', 404);
    const { conversation, draft } = JSON.parse(row.body);
    return { id: row.id, title: row.title, conversation, draft: draft ?? null, updatedAt: new Date(row.updated_at).toISOString() };
  }

  function save(accountId, id, { conversation, draft = null }) {
    if (!ID.test(id)) throw new ChatError('That chat is not valid.');
    if (!Array.isArray(conversation) || !conversation.length || !conversation.every((m) => ['user', 'assistant'].includes(m?.role))) {
      throw new ChatError('That conversation is not valid.');
    }
    const body = JSON.stringify({ conversation, draft });
    if (body.length > MAX_BYTES) throw new ChatError('This chat is too long to keep. Start a new one.', 413);
    const owner = db.get('SELECT account_id FROM chats WHERE id = ?', id)?.account_id;
    if (owner && owner !== accountId) throw new ChatError('That chat is not valid.');
    const at = now();
    db.tx(() => {
      // A name the person gave stays; otherwise the title follows the conversation.
      if (owner) db.run('UPDATE chats SET title = CASE WHEN named = 1 THEN title ELSE ? END, body = ?, updated_at = ? WHERE id = ?', titleOf(conversation), body, at, id);
      else db.insert('chats', { id, account_id: accountId, title: titleOf(conversation), body, created_at: at, updated_at: at });
      // Only the latest ones stay.
      db.run(`DELETE FROM chats WHERE account_id = ? AND id NOT IN (SELECT id FROM chats WHERE account_id = ? ORDER BY updated_at DESC LIMIT ${MAX_KEPT})`, accountId, accountId);
    });
    return { id, title: db.get('SELECT title FROM chats WHERE id = ?', id)?.title ?? titleOf(conversation) };
  }

  /** The person's own name for a chat. Empty goes back to the first thing they wrote. */
  function rename(accountId, id, title) {
    const row = db.get('SELECT body FROM chats WHERE id = ? AND account_id = ?', id, accountId);
    if (!row) throw new ChatError('That chat is not here any more.', 404);
    const clean = String(title ?? '').replace(/\s+/g, ' ').trim().slice(0, 80);
    const next = clean || titleOf(JSON.parse(row.body).conversation);
    db.run('UPDATE chats SET title = ?, named = ? WHERE id = ?', next, clean ? 1 : 0, id);
    return { id, title: next };
  }

  const remove = (accountId, id) => db.run('DELETE FROM chats WHERE id = ? AND account_id = ?', id, accountId).changes > 0;

  /**
   * Orders confirmed before they remembered their chat: joined to the chat where the person
   * wrote that same order, when there is one.
   */
  function linkOrders() {
    const loose = db.all(`SELECT id, account_id, rule_text FROM orders WHERE chat_id IS NULL AND status != 'draft'`);
    const said = (text) => String(text ?? '').replace(/\s+/g, ' ').trim();
    let linked = 0;
    for (const o of loose) {
      const rule = said(o.rule_text);
      if (!rule) continue;
      const rows = db.all('SELECT id, body FROM chats WHERE account_id = ? ORDER BY updated_at DESC', o.account_id);
      const match = rows.find((c) => {
        const { conversation = [] } = JSON.parse(c.body);
        const asked = conversation.filter((m) => m.role === 'user').map((m) => said(m.text));
        return asked.includes(rule) || said(asked.join(' ')) === rule || (asked[0] && rule.startsWith(asked[0]));
      });
      if (match) { db.run('UPDATE orders SET chat_id = ? WHERE id = ?', match.id, o.id); linked++; }
    }
    return linked;
  }

  return { list, get, save, rename, remove, linkOrders };
}
