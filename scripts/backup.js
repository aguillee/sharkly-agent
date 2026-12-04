// Copies the live database to a dated file and keeps the last 14.
//
//   node scripts/backup.js [folder]
//
// The copy holds every user's key wrapped with MASTER_KEY. Without MASTER_KEY
// the history cannot be decrypted, so keep that key somewhere else.

import dotenv from 'dotenv';
import { existsSync, mkdirSync, readdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';

dotenv.config({ quiet: true });

const source = process.env.DB_PATH || 'data/sharkly.db';
const folder = process.argv[2] || 'data/backups';
if (!existsSync(source)) {
  // Normal until the first live start: the simulation is not worth a backup.
  console.log(`There is no database at ${source} yet`);
  process.exit(0);
}
mkdirSync(folder, { recursive: true, mode: 0o700 });

const file = join(folder, `sharkly-${new Date().toISOString().slice(0, 19).replaceAll(':', '-')}.db`);
const db = new DatabaseSync(source, { readOnly: true });
db.prepare('VACUUM INTO ?').run(file);
db.close();

const copies = readdirSync(folder).filter((name) => /^sharkly-.*\.db$/.test(name)).sort();
for (const old of copies.slice(0, -14)) rmSync(join(folder, old));
console.log(`Saved ${file}`);
