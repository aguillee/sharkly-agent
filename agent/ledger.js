// The public record of the agent: one HCS topic, open to anyone, with every
// purchase it finished. It names the NFT, the price and the transactions, and
// leaves out the order, the wallet and the reasons, which stay in the encrypted
// history of each user. Anyone can see how the agent behaves without asking Sharkly.

import { tinybarToHbar } from './hbar.js';

const TOPIC_KEY = 'public_topic';
export const PUBLIC_TOPIC_MEMO = 'Sharkly v2 public record of purchases';

export function createLedger({ db, chain, now = Date.now }) {
  /** One entry per outcome: a purchase that was refunded and then bought shows both. */
  function queueFinished() {
    const rows = db.all(
      `SELECT p.*, o.spec_json FROM purchases p JOIN orders o ON o.id = p.order_id
       WHERE p.state IN ('delivered','refunded')
       AND (p.id || ':' || p.state || ':' || p.tries) NOT IN (SELECT key FROM public_record)
       ORDER BY p.updated_at`,
    );
    for (const p of rows) {
      const spec = JSON.parse(p.spec_json);
      const bought = p.state === 'delivered';
      const tx = Object.fromEntries(
        Object.entries({ pull: p.pull_tx, buy: p.buy_tx, deliver: p.deliver_tx, refund: p.refund_tx }).filter(([, id]) => id),
      );
      // Built once and saved: a retry after a timeout sends the same bytes.
      const message = JSON.stringify({
        app: 'sharkly',
        v: 1,
        record: 'public',
        type: bought ? 'bought' : 'refunded',
        collection: spec.collection ?? null,
        nft: { token: p.token, serial: p.serial },
        priceHbar: tinybarToHbar(p.price_tb),
        decided: spec.mode === 'direct' ? 'by the order' : 'after a study',
        try: p.tries,
        tx,
        at: new Date(p.updated_at).toISOString(),
      });
      db.insert('public_record', { key: `${p.id}:${p.state}:${p.tries}`, purchase_id: p.id, message, created_at: now() });
    }
  }

  return {
    topicId: () => db.getKv(TOPIC_KEY),

    count: () => db.get('SELECT COUNT(*) n FROM public_record WHERE hcs_seq IS NOT NULL').n,

    /** Writes what is pending. A simulation writes nothing on Hedera. */
    async publishPending() {
      if (chain.simulated) return 0;
      queueFinished();
      const pending = db.all('SELECT * FROM public_record WHERE hcs_seq IS NULL ORDER BY rowid LIMIT 20');
      if (!pending.length) return 0;
      let topicId = db.getKv(TOPIC_KEY);
      if (!topicId) {
        topicId = await chain.createTopic(PUBLIC_TOPIC_MEMO);
        db.setKv(TOPIC_KEY, topicId);
      }
      for (const row of pending) {
        const { txId, sequence } = await chain.submitMessage(topicId, row.message);
        db.run('UPDATE public_record SET hcs_tx = ?, hcs_seq = ? WHERE key = ?', txId, sequence, row.key);
      }
      return pending.length;
    },
  };
}
