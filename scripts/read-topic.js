// Reads and decrypts a user's Sharkly topic straight from Hedera, without the
// Sharkly server. The key file is downloaded from the panel.
//
//   node scripts/read-topic.js sharkly-key-0.0.1234.json

import { readFileSync } from 'node:fs';
import { readTopic } from '../agent/app.js';
import { readEnvelopes } from '../agent/audit.js';
import { createMirror } from '../agent/mirror.js';

const file = process.argv[2];
if (!file) {
  console.error('Usage: node scripts/read-topic.js <key file>');
  process.exit(1);
}
const { accountId, topicId, network, key } = JSON.parse(readFileSync(file, 'utf8'));
if (!/^0\.0\.\d+$/.test(topicId ?? '')) {
  console.error('This user has nothing published on Hedera yet.');
  process.exit(1);
}
const host = network === 'testnet' ? 'testnet.mirrornode' : 'mainnet-public.mirrornode';
const mirror = createMirror({ baseUrl: `https://${host}.hedera.com` });
const entries = readEnvelopes(await readTopic(mirror, topicId), Buffer.from(key, 'hex'), accountId);
for (const { at, type, data, linked, unreadable } of entries) {
  if (unreadable) console.log('-- unreadable message --');
  else console.log(`${at}  ${type}${linked ? '' : '  (a previous message is missing)'}\n${JSON.stringify(data, null, 2)}\n`);
}
