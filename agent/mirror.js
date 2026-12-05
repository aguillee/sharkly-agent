// Read-only access to Hedera through the public mirror node.

import { proto } from '@hiero-ledger/proto';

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
  const mirrorTxId = (id) => {
    // Only a real transaction id, so a crafted one cannot point the lookup at another path.
    if (!/^0\.0\.\d+@\d+\.\d+$/.test(String(id))) throw new MirrorError('That is not a Hedera transaction id.');
    return id.replace('@', '-').replace(/\.(\d+)$/, '-$1');
  };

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

    /**
     * Whether the account can receive an NFT of this collection: it is associated, or it has
     * a free automatic association (-1 means unlimited).
     */
    async canReceive(accountId, tokenId) {
      if (await this.isAssociated(accountId, tokenId)) return true;
      const account = await get(`accounts/${accountId}`);
      const max = account?.max_automatic_token_associations ?? 0;
      if (max === -1) return true;
      if (max === 0) return false;
      const res = await get(`accounts/${accountId}/tokens?limit=100`);
      const used = (res?.tokens ?? []).filter((t) => t.automatic_association).length;
      return used < max && !res?.links?.next;
    },

    /** Collections where the owner let this spender move every NFT ("approved for all"). */
    async getCollectionApprovals(owner, spender) {
      const tokens = new Set();
      let path = `accounts/${owner}/allowances/nfts?limit=100`;
      for (let page = 0; path && page < 10; page++) {
        const res = await get(path);
        for (const a of res?.allowances ?? []) if (a.spender === spender && a.approved_for_all) tokens.add(a.token_id);
        path = res?.links?.next?.replace(/^\/api\/v1\//, '') ?? null;
      }
      return tokens;
    },

    /** NFTs of an account, with the spender each serial is approved for. */
    async getAccountNfts(accountId, { max = 5000 } = {}) {
      const nfts = [];
      let path = `accounts/${accountId}/nfts?limit=100&order=desc`;
      while (path && nfts.length < max) {
        const res = await get(path);
        nfts.push(...(res?.nfts ?? []).filter((n) => !n.deleted));
        path = res?.links?.next?.replace(/^\/api\/v1\//, '') ?? null;
      }
      return nfts.slice(0, max).map((n) => ({ token: n.token_id, serial: n.serial_number, spender: n.spender ?? null }));
    },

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

    /** The result and the HBAR transfers of a transaction, or null while the mirror node knows nothing about it. */
    async getHbarTransfers(transactionId) {
      const res = await get(`transactions/${mirrorTxId(transactionId)}`);
      const main = res?.transactions?.find((t) => t.nonce === 0) ?? res?.transactions?.[0];
      if (!main) return null;
      return { result: main.result, transfers: (main.transfers ?? []).map((t) => ({ account: t.account, amount: Number(t.amount) })) };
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

    /**
     * The scheduled transaction that will set the HBAR allowance of owner to spender to zero,
     * still waiting for its date. The earliest one wins, because it is the one that ends the limit.
     */
    async getAllowanceEnd(owner, spender, nowMs = Date.now()) {
      const res = await get(`schedules?account.id=${owner}&order=desc&limit=50`);
      const ends = (res?.schedules ?? [])
        .filter((s) => !s.deleted && !s.executed_timestamp && s.wait_for_expiry && Number(s.expiration_time) * 1000 > nowMs)
        .filter((s) => endsAllowance(s.transaction_body, owner, spender))
        .map((s) => ({ scheduleId: s.schedule_id, at: Math.round(Number(s.expiration_time) * 1000) }))
        .sort((a, b) => a.at - b.at);
      return ends[0] ?? null;
    },

    /** The mirror node rejects "gt:0", so this asks from the next message on. */
    async getTopicMessages(topicId, { after = 0, limit = 100 } = {}) {
      const res = await get(`topics/${topicId}/messages?sequencenumber=gte:${after + 1}&limit=${limit}&order=asc`);
      return res?.messages ?? [];
    },
  };
}

// Zero parts are left out of the bytes, so they come back empty.
const accountOf = (id) => (id ? `${Number(id.shardNum ?? 0)}.${Number(id.realmNum ?? 0)}.${Number(id.accountNum ?? 0)}` : null);

/** True when a scheduled body only sets the HBAR allowance of owner to spender to zero. */
export function endsAllowance(base64Body, owner, spender) {
  try {
    const body = proto.SchedulableTransactionBody.decode(Buffer.from(base64Body, 'base64'));
    const list = body.cryptoApproveAllowance?.cryptoAllowances ?? [];
    return (
      list.length > 0 &&
      list.every((a) => accountOf(a.spender) === spender && Number(a.amount) === 0 && [owner, null].includes(accountOf(a.owner)))
    );
  } catch {
    return false;
  }
}
