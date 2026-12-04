// The log of everything Sharkly thinks and does, one HCS topic per user.
//
// Events are first written to the database and then published in order. The
// message is an encrypted envelope that also carries the hash of the previous
// one, so a missing or altered entry can be noticed.

import { open, seal, sha256, unwrapKey } from './crypto.js';

// While money is moving, the decision behind it stays private to avoid giving
// other buyers any hint, even by its timing.
const IN_FLIGHT = `('created','pulling','funded','buying','refund_due','refunding')`;

export function createAudit({ db, chain, config, bus, now = Date.now }) {
  const keyOf = (user) => unwrapKey(config.masterKey, user.account_id, user.key_wrapped);

  function record({ accountId, orderId = null, studyId = null, type, data = {} }) {
    const createdAt = now();
    const { lastInsertRowid } = db.insert('events', {
      account_id: accountId,
      order_id: orderId,
      study_id: studyId,
      type,
      data_json: JSON.stringify(data),
      created_at: createdAt,
    });
    bus?.emit('event', { accountId, id: Number(lastInsertRowid), orderId, studyId, type, data, createdAt });
    return Number(lastInsertRowid);
  }

  function buildEnvelope(user, event) {
    const previous = db.get(
      'SELECT envelope FROM events WHERE account_id = ? AND id < ? AND envelope IS NOT NULL ORDER BY id DESC LIMIT 1',
      user.account_id,
      event.id,
    );
    const body = {
      id: event.id,
      at: new Date(event.created_at).toISOString(),
      type: event.type,
      order: event.order_id,
      study: event.study_id,
      data: JSON.parse(event.data_json),
    };
    return JSON.stringify({
      app: 'sharkly',
      v: 1,
      enc: 'A256GCM',
      prev: previous ? sha256(previous.envelope) : null,
      box: seal(keyOf(user), body, user.account_id),
    });
  }

  async function publishUser(user) {
    const pending = db.all(
      'SELECT * FROM events WHERE account_id = ? AND hcs_seq IS NULL ORDER BY id LIMIT 20',
      user.account_id,
    );
    if (!pending.length) return 0;
    let topicId = user.topic_id;
    if (!topicId) {
      topicId = await chain.createTopic();
      db.run('UPDATE users SET topic_id = ? WHERE account_id = ?', topicId, user.account_id);
    }
    for (const event of pending) {
      // Saved before sending: a retry after a timeout repeats the same bytes, so
      // a duplicated message is recognisable by its hash.
      const envelope = event.envelope ?? buildEnvelope(user, event);
      db.run('UPDATE events SET envelope = ? WHERE id = ?', envelope, event.id);
      const { txId, sequence } = await chain.submitMessage(topicId, envelope);
      db.run('UPDATE events SET hcs_tx = ?, hcs_seq = ? WHERE id = ?', txId, sequence, event.id);
      bus?.emit('published', { accountId: user.account_id, id: event.id, sequence, txId });
    }
    return pending.length;
  }

  return {
    record,
    keyOf,

    /** Publishes what is pending. One user failing does not hold back the others. */
    async publishPending() {
      const users = db.all(
        `SELECT * FROM users u WHERE EXISTS (SELECT 1 FROM events e WHERE e.account_id = u.account_id AND e.hcs_seq IS NULL)
         AND NOT EXISTS (SELECT 1 FROM purchases p WHERE p.account_id = u.account_id AND p.state IN ${IN_FLIGHT})`,
      );
      let published = 0;
      for (const user of users) {
        try {
          published += await publishUser(user);
        } catch (err) {
          console.error(`[audit] could not publish for ${user.account_id}: ${err.message}`);
        }
      }
      return published;
    },
  };
}

/** Reads a topic back from its raw messages. Used by the panel check and the standalone script. */
export function readEnvelopes(messages, key, accountId) {
  const seen = new Set();
  const entries = [];
  let previousHash = null;
  for (const raw of messages) {
    const hash = sha256(raw);
    if (seen.has(hash)) continue;
    seen.add(hash);
    try {
      const envelope = JSON.parse(raw);
      const body = open(key, envelope.box, accountId);
      entries.push({ ...body, linked: envelope.prev === previousHash });
      previousHash = hash;
    } catch {
      entries.push({ unreadable: true, linked: false });
    }
  }
  return entries;
}
