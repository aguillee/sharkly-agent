// Starts Sharkly v2: the web, the API and the watcher, in one process.

import dotenv from 'dotenv';
import { EventEmitter } from 'node:events';
import { setDefaultAutoSelectFamilyAttemptTimeout } from 'node:net';
import { SentxClient } from 'hak-sharkly-plugin';
import { createAnalyst } from './analyst.js';
import { createApp } from './app.js';
import { createAudit } from './audit.js';
import { createAuth, toPublicKey } from './auth.js';
import { createChain, createDryRunChain, parsePrivateKey } from './chain.js';
import { loadConfig } from './config.js';
import { openDb } from './db.js';
import { createEngine } from './engine.js';
import { createLedger } from './ledger.js';
import { createChats } from './chats.js';
import { createChatFees } from './fees.js';
import { createListings } from './listings.js';
import { createLlm } from './llm.js';
import { createMarket } from './market.js';
import { createMirror } from './mirror.js';
import { createPurchases } from './purchases.js';
import { createRules } from './rules.js';
import { createSends } from './sends.js';
import { createWatch } from './watch.js';
import { createPictures, loadImage } from './images.js';
import { createShowcase } from './showcase.js';
import { createTraitShapes } from './trait-shape.js';

dotenv.config({ quiet: true });
// Node gives each address 250 ms, too little for a slow connection.
setDefaultAutoSelectFamilyAttemptTimeout(3000);

let config;
try {
  config = loadConfig();
} catch (err) {
  console.error(`Sharkly cannot start: ${err.message}`);
  process.exit(1);
}

const bus = new EventEmitter().setMaxListeners(0);
const db = openDb(config.dbPath);
const mirror = createMirror({ baseUrl: config.mirrorUrl });
const sentx = new SentxClient(config.sentx);
const market = createMarket({ sentx, mirror });
const llm = createLlm({ apiKey: config.anthropicApiKey, model: config.model });

if (!config.dryRun) {
  const account = await mirror.getAccount(config.agentAccountId);
  const onChain = toPublicKey(account?.key).toStringRaw();
  if (onChain !== parsePrivateKey(config.agentPrivateKey).publicKey.toStringRaw()) {
    console.error('Sharkly cannot start: AGENT_PRIVATE_KEY does not belong to AGENT_ACCOUNT_ID');
    process.exit(1);
  }
}
const chain = config.dryRun ? createDryRunChain() : createChain({ config, mirror, sentx });

const audit = createAudit({ db, chain, config, bus });
const purchases = createPurchases({ db, chain, mirror, market, audit, config });
const analyst = createAnalyst({ llm: createLlm({ apiKey: config.anthropicApiKey, model: config.studyModel }), market });
const watch = createWatch({ db, market, bus, config });
const ledger = createLedger({ db, chain });
const engine = createEngine({ db, market, analyst, purchases, audit, ledger, watch, bus, config });
const auth = createAuth({ db, mirror, config });
const pictures = createPictures({ db });
const traitShapes = createTraitShapes({ db, market, fetchPicture: pictures });
const rules = createRules({ llm, market, mirror, config, fetchImage: (image) => loadImage(image, { get: pictures }) });
const showcase = createShowcase({ market, mirror });
const listings = createListings({ db, sentx, mirror, market, audit, config });
const sends = createSends({ mirror, audit });
const chats = createChats({ db });
const fees = createChatFees({ db, chain, mirror, audit, config });
chats.linkOrders();
const app = createApp({ showcase, db, auth, rules, engine, watch, audit, ledger, listings, sends, chats, fees, market, mirror, chain, config, bus, pictures, traitShapes });

const server = app.listen(config.port, config.host, () => {
  const mode = config.dryRun ? 'DRY RUN, no transaction is sent' : `LIVE on ${config.network}`;
  console.log(`Sharkly v2 on port ${config.port} (${mode}), agent ${config.agentAccountId}, chat ${config.model}, studies ${config.studyModel}`);
});
engine.start();
showcase();

async function shutdown(signal) {
  console.log(`${signal}: finishing what is in progress`);
  server.close();
  server.closeAllConnections();
  await Promise.race([engine.stop(), new Promise((resolve) => setTimeout(resolve, 25_000))]);
  chain.close();
  db.close();
  process.exit(0);
}
process.once('SIGTERM', shutdown);
process.once('SIGINT', shutdown);
