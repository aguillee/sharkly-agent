// Read-only access to Hedera through the public mirror node.

const TIMEOUT_MS = 10_000;

export class MirrorError extends Error {}

export function createMirror({ baseUrl, fetchImpl = fetch }) {
  /** Returns null on 404 and throws on anything else that is not a 200. */
  async function get(path) {
    let res;
    try {
      res = await fetchImpl(`${baseUrl}/api/v1/${path}`, {
        headers: { accept: 'application/json' },
        signal: AbortSignal.timeout(TIMEOUT_MS),
      });
    } catch (err) {
      throw new MirrorError(`Mirror node unreachable: ${err.message}`);
    }
    if (res.status === 404) return null;
    if (!res.ok) throw new MirrorError(`Mirror node answered ${res.status} for ${path.split('?')[0]}`);
    return res.json();
  }

  /** "0.0.5@1700000000.000000001" becomes "0.0.5-1700000000-000000001". */
  const mirrorTxId = (id) => id.replace('@', '-').replace(/\.(\d+)$/, '-$1');

  return {
    getAccount: (accountId) => get(`accounts/${accountId}?transactions=false`),

    async getBalanceTinybar(accountId) {
      return Number((await get(`accounts/${accountId}?transactions=false`))?.balance?.balance ?? 0);
    },

    /** What is left of the HBAR allowance, capped by the real balance of the owner. */
    async getAllowance(owner, spender) {
      const [allowances, balance] = await Promise.all([
        get(`accounts/${owner}/allowances/crypto?spender.id=${spender}`),
        this.getBalanceTinybar(owner),
      ]);
      const row = allowances?.allowances?.find((a) => a.spender === spender);
      const remaining = Number(row?.amount ?? 0);
      return { remaining, granted: Number(row?.amount_granted ?? 0), balance, usable: Math.min(remaining, balance) };
    },

    getToken: (tokenId) => get(`tokens/${tokenId}`),

    async searchNftTokens(name, limit = 100) {
      const res = await get(`tokens?type=NON_FUNGIBLE_UNIQUE&limit=${limit}&name=${encodeURIComponent(name)}`);
      return res?.tokens ?? [];
    },

    /** US dollars per HBAR, as Hedera itself uses for its fees. */
    async getHbarUsd() {
      const { cent_equivalent: cents, hbar_equivalent: hbars } = (await get('network/exchangerate')).current_rate;
      return cents / hbars / 100;
    },

    async getNftOwner(tokenId, serial) {
      const nft = await get(`tokens/${tokenId}/nfts/${serial}`);
      return nft && !nft.deleted ? nft.account_id : null;
    },

    async isAssociated(accountId, tokenId) {
      const res = await get(`accounts/${accountId}/tokens?token.id=${tokenId}`);
      return Boolean(res?.tokens?.length);
    },

    /**
     * Outcome of a transaction: the Hedera result ("SUCCESS", ...) or null while
     * the mirror node knows nothing about it.
     */
    async getTransactionResult(transactionId) {
      const res = await get(`transactions/${mirrorTxId(transactionId)}`);
      const main = res?.transactions?.find((t) => t.nonce === 0) ?? res?.transactions?.[0];
      return main?.result ?? null;
    },

    /** Consensus time, in seconds, up to which the mirror node has data. */
    async getLatestTimestamp() {
      const res = await get('blocks?limit=1&order=desc');
      return Number(res?.blocks?.[0]?.timestamp?.to?.split('.')[0] ?? 0);
    },

    async isAirdropPending(sender, receiver, tokenId, serial) {
      const res = await get(
        `accounts/${sender}/airdrops/outstanding?receiver.id=${receiver}&token.id=${tokenId}&serialnumber=${serial}`,
      );
      return Boolean(res?.airdrops?.length);
    },

    /** The mirror node rejects "gt:0", so this asks from the next message on. */
    async getTopicMessages(topicId, { after = 0, limit = 100 } = {}) {
      const res = await get(`topics/${topicId}/messages?sequencenumber=gte:${after + 1}&limit=${limit}&order=asc`);
      return res?.messages ?? [];
    },
  };
}
