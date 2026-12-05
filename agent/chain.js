// Everything that signs with the agent key. The rest of the code only sees
// `prepare*` functions: they return the transaction id first, so the caller can
// save it, and a `submit` function that sends the transaction.

import {
  AccountId,
  Client,
  Hbar,
  HbarUnit,
  NftId,
  PrivateKey,
  ReceiptStatusError,
  TokenAirdropTransaction,
  TokenAssociateTransaction,
  TokenId,
  TopicCreateTransaction,
  TopicId,
  TopicMessageSubmitTransaction,
  Transaction,
  TransactionId,
  TransferTransaction,
} from '@hiero-ledger/sdk';
import { tinybarToHbar } from './hbar.js';
import { inspectSale } from './sale-inspector.js';

// A Hedera transaction can only reach consensus during its validity window
// (120 s at most here). Past that, plus a margin, "not found" means "never ran".
const DEAD_AFTER_S = 200;

/** Same convention as v1: 0x means ECDSA, anything else is DER or ED25519. */
export const parsePrivateKey = (key) =>
  key.startsWith('0x') ? PrivateKey.fromStringECDSA(key) : PrivateKey.fromString(key);

const tinybars = (n) => Hbar.from(n, HbarUnit.Tinybar);

export function createChain({ config, mirror, sentx }) {
  const agent = config.agentAccountId;
  const key = parsePrivateKey(config.agentPrivateKey);
  const client = (config.network === 'mainnet' ? Client.forMainnet() : Client.forTestnet()).setOperator(agent, key);
  client.setDefaultMaxTransactionFee(new Hbar(5));

  /**
   * Sends a transaction. Returns "SUCCESS", a Hedera error status, or null when
   * we cannot tell (timeouts, dropped connections). Null is settled later by
   * asking the mirror node: we never guess when money is involved.
   */
  const submitter = (tx) => async () => {
    try {
      const response = await tx.execute(client);
      const receipt = await response.getReceipt(client);
      return receipt.status.toString();
    } catch (err) {
      if (err instanceof ReceiptStatusError) return err.status.toString();
      console.error(`[chain] outcome unknown for ${tx.transactionId}: ${err.message}`);
      return null;
    }
  };

  const prepared = (tx) => {
    const transactionId = TransactionId.generate(agent);
    tx.setTransactionId(transactionId).freezeWith(client);
    return { txId: transactionId.toString(), submit: submitter(tx) };
  };

  const executeNow = async (tx) => {
    const response = await tx.execute(client);
    return { response, receipt: await response.getReceipt(client) };
  };

  return {
    simulated: false,

    /** Moves the exact price from the user to the agent through the allowance. */
    async preparePull({ user, priceTinybar, memo }) {
      return prepared(
        new TransferTransaction()
          .addApprovedHbarTransfer(AccountId.fromString(user), tinybars(-priceTinybar))
          .addHbarTransfer(agent, tinybars(priceTinybar))
          .setTransactionMemo(memo),
      );
    },

    /** Gets the SentX sale, checks it and leaves it ready to be signed and sent. */
    async prepareSale({ token, serial, priceTinybar }) {
      const offer = await sentx.requestBuyTx({
        token_address: token,
        serial_number: serial,
        user_address: agent,
        price: tinybarToHbar(priceTinybar),
      });
      if (!offer.success) throw new Error(`SentX rejected the purchase: ${offer.apimessage || 'no reason given'}`);
      if (offer.isEvmNft) throw new Error('ERC-721 collections are not supported');
      if (!offer.transBytes?.data?.length) throw new Error('SentX did not return a transaction');

      const tx = Transaction.fromBytes(Uint8Array.from(offer.transBytes.data));
      const { transactionId } = inspectSale(tx, { agent, token, serial, priceTinybar });
      return { txId: transactionId, saleCode: offer.saleVerificationCode, submit: submitter(tx) };
    },

    /** Tells SentX that its sale reached consensus. */
    confirmSale: ({ saleCode, txId }) => sentx.confirmBuy({ saleVerificationCode: saleCode, transactionId: txId }),

    /**
     * Sends the NFT to the user. An airdrop covers every case: it arrives
     * directly when the account can receive it, and waits to be claimed if not.
     */
    async prepareDelivery({ user, token, serial, memo }) {
      return prepared(
        new TokenAirdropTransaction()
          .addNftTransfer(new NftId(TokenId.fromString(token), serial), agent, user)
          .setTransactionMemo(memo),
      );
    },

    async prepareRefund({ user, priceTinybar, memo }) {
      return prepared(
        new TransferTransaction()
          .addHbarTransfer(agent, tinybars(-priceTinybar))
          .addHbarTransfer(user, tinybars(priceTinybar))
          .setTransactionMemo(memo),
      );
    },

    /** Final result of an earlier transaction, "NOT_EXECUTED", or null if it is too soon to know. */
    async outcome(txId) {
      const result = await mirror.getTransactionResult(txId);
      if (result) return result;
      const validStart = Number(txId.split('@')[1].split('.')[0]);
      return (await mirror.getLatestTimestamp()) > validStart + DEAD_AFTER_S ? 'NOT_EXECUTED' : null;
    },

    async ensureAssociated(token) {
      if (await mirror.isAssociated(agent, token)) return false;
      try {
        await executeNow(new TokenAssociateTransaction().setAccountId(agent).setTokenIds([token]));
      } catch (err) {
        if (!String(err.message).includes('TOKEN_ALREADY_ASSOCIATED_TO_ACCOUNT')) throw err;
      }
      return true;
    },

    async createTopic(memo = 'Sharkly v2 encrypted agent log') {
      const { receipt } = await executeNow(
        new TopicCreateTransaction().setTopicMemo(memo).setSubmitKey(key.publicKey),
      );
      return receipt.topicId.toString();
    },

    async submitMessage(topicId, message) {
      const { response, receipt } = await executeNow(
        new TopicMessageSubmitTransaction()
          .setTopicId(TopicId.fromString(topicId))
          .setMessage(message)
          .setMaxChunks(40),
      );
      return { txId: response.transactionId.toString(), sequence: Number(receipt.topicSequenceNumber) };
    },

    close: () => client.close(),
  };
}

/**
 * Same interface without touching Hedera or SentX. It is the default mode, used
 * in development and tests: the whole product runs and no money moves.
 */
export function createDryRunChain() {
  let counter = 0;
  const prepared = async () => ({
    txId: `dry-run@${Math.floor(Date.now() / 1000)}.${++counter}`,
    saleCode: 'dry-run',
    submit: async () => 'SUCCESS',
  });
  return {
    simulated: true,
    preparePull: prepared,
    prepareSale: prepared,
    prepareDelivery: prepared,
    prepareRefund: prepared,
    confirmSale: async () => ({ success: true }),
    outcome: async () => 'SUCCESS',
    ensureAssociated: async () => false,
    createTopic: async () => 'dry-run',
    submitMessage: async () => ({ txId: `dry-run@${Date.now()}`, sequence: ++counter }),
    close() {},
  };
}
