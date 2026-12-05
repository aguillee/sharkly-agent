// Runtime configuration for Sharkly v2. Every limit the model must not be able
// to change lives here, on the server.

import { hbarToTinybar } from './hbar.js';

const MIRRORS = {
  mainnet: 'https://mainnet-public.mirrornode.hedera.com',
  testnet: 'https://testnet.mirrornode.hedera.com',
};

// A money limit is off unless it is set.
const optionalHbar = (env, name) => (env[name] === undefined || env[name] === '' ? null : hbarToTinybar(positive(env, name, 0)));
const positive = (env, name, fallback) => {
  const raw = env[name];
  if (raw === undefined || raw === '') return fallback;
  const n = Number(raw);
  if (!Number.isFinite(n) || n <= 0) throw new Error(`${name} must be a positive number, got "${raw}"`);
  return n;
};

export function loadConfig(env = process.env) {
  // Dry run is the default: real money needs an explicit DRY_RUN=false.
  const dryRun = env.DRY_RUN !== 'false';
  const network = env.HEDERA_NETWORK || 'mainnet';
  if (!MIRRORS[network]) throw new Error(`Unsupported HEDERA_NETWORK "${network}"`);

  const required = ['SENTX_API_KEY', 'ANTHROPIC_API_KEY', 'MASTER_KEY', 'AGENT_ACCOUNT_ID'];
  if (!dryRun) {
    required.push(
      'AGENT_PRIVATE_KEY',
      'SENTX_AFFILIATE_KEY',
      'HEDERA_AFFILIATE_ACCOUNT_ID',
      'HEDERA_AFFILIATE_PRIVATE_KEY',
      'PUBLIC_URL',
    );
  }
  const missing = required.filter((name) => !env[name]);
  if (missing.length) throw new Error(`Missing environment variables: ${missing.join(', ')}`);
  if (!/^[0-9a-f]{64}$/i.test(env.MASTER_KEY)) {
    throw new Error('MASTER_KEY must be 64 hex characters. Create one with: openssl rand -hex 32');
  }

  const publicUrl = new URL(env.PUBLIC_URL || 'http://localhost:3000').origin;
  // On your own computer nothing travels over the network, so http is fine there.
  if (!dryRun && !publicUrl.startsWith('https://') && new URL(publicUrl).hostname !== 'localhost') {
    throw new Error('PUBLIC_URL must use https when DRY_RUN=false, except on localhost');
  }

  return {
    dryRun,
    network,
    mirrorUrl: MIRRORS[network],
    publicUrl,
    port: positive(env, 'PORT', 3000),
    // Only this machine: the HTTPS proxy is the one facing the internet.
    host: env.HOST || '127.0.0.1',
    // Two files, so an order confirmed in simulation can never spend real HBAR.
    dbPath: env.DB_PATH || (dryRun ? 'data/simulation.db' : 'data/sharkly.db'),
    masterKey: Buffer.from(env.MASTER_KEY, 'hex'),
    // SIGN_IN=closed shows the website and lets nobody in.
    signInOpen: env.SIGN_IN !== 'closed',
    walletConnectProjectId: env.WALLETCONNECT_PROJECT_ID || '',
    model: env.LLM_MODEL || 'claude-opus-5-5',
    // Studying an NFT is the same few lookups every time, and Sonnet decides them as Opus
    // does at half the price; the chat keeps Opus for the open conversations.
    studyModel: env.LLM_STUDY_MODEL || 'claude-sonnet-5-5',
    // Paid once per new chat to the agent, through the allowance, for its running costs.
    chatFeeHbar: env.CHAT_FEE_HBAR === undefined ? 1 : Number(env.CHAT_FEE_HBAR),
    anthropicApiKey: env.ANTHROPIC_API_KEY,
    agentAccountId: env.AGENT_ACCOUNT_ID,
    agentPrivateKey: env.AGENT_PRIVATE_KEY,
    sentx: {
      apiKey: env.SENTX_API_KEY,
      affiliateKey: env.SENTX_AFFILIATE_KEY,
      affiliateAccountId: env.HEDERA_AFFILIATE_ACCOUNT_ID,
      affiliatePrivateKey: env.HEDERA_AFFILIATE_PRIVATE_KEY,
    },
    // The SentX account that moves a listed NFT when someone buys it.
    sentxMarketAccount: env.SENTX_MARKET_ACCOUNT || '0.0.10479056',
    limits: {
      // Off by default: the allowance each person signs on Hedera is the limit.
      perPurchaseTinybar: optionalHbar(env, 'MAX_HBAR_PER_PURCHASE'),
      perDayTinybar: optionalHbar(env, 'MAX_HBAR_PER_USER_DAY'),
      studiesPerUserDay: positive(env, 'MAX_STUDIES_PER_USER_DAY', 30),
      studiesPerDay: positive(env, 'MAX_STUDIES_PER_DAY', 300),
      // Model tokens a day (see spend.js): per account, and for the whole server.
      aiUnitsPerUserDay: positive(env, 'AI_UNITS_PER_USER_DAY', 3_000_000),
      aiUnitsPerDay: positive(env, 'AI_UNITS_PER_DAY', 30_000_000),
      activeOrdersPerUser: positive(env, 'MAX_ACTIVE_ORDERS_PER_USER', 5),
      maxOrderDays: 90,
    },
    pollMs: positive(env, 'POLL_SECONDS', 15) * 1000,
  };
}
