// SQLite storage, through the driver built into Node. One process, one file.

import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { DatabaseSync } from 'node:sqlite';

const SCHEMA = `
CREATE TABLE IF NOT EXISTS users (
  account_id   TEXT PRIMARY KEY,
  key_wrapped  TEXT NOT NULL,
  topic_id     TEXT,
  stopped      INTEGER NOT NULL DEFAULT 0,
  created_at   INTEGER NOT NULL,
  last_seen_at INTEGER NOT NULL,
  prev_seen_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS login_nonces (
  nonce      TEXT PRIMARY KEY,
  account_id TEXT NOT NULL,
  message    TEXT NOT NULL,
  expires_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS sessions (
  token_hash TEXT PRIMARY KEY,
  account_id TEXT NOT NULL REFERENCES users(account_id),
  expires_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS orders (
  id           TEXT PRIMARY KEY,
  account_id   TEXT NOT NULL REFERENCES users(account_id),
  status       TEXT NOT NULL CHECK (status IN ('draft','active','paused','completed','expired','cancelled')),
  status_note  TEXT,
  rule_text    TEXT NOT NULL,
  spec_json    TEXT NOT NULL,
  token        TEXT NOT NULL,
  scanned      INTEGER NOT NULL DEFAULT 0,
  created_at   INTEGER NOT NULL,
  confirmed_at INTEGER,
  expires_at   INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS orders_token ON orders(status, token);
CREATE TABLE IF NOT EXISTS studies (
  id          TEXT PRIMARY KEY,
  order_id    TEXT NOT NULL REFERENCES orders(id),
  account_id  TEXT NOT NULL,
  token       TEXT NOT NULL,
  serial      INTEGER NOT NULL,
  price_tb    INTEGER NOT NULL,
  name        TEXT,
  image       TEXT,
  status      TEXT NOT NULL CHECK (status IN ('running','done','failed')),
  verdict     TEXT,
  result_json TEXT,
  created_at  INTEGER NOT NULL,
  UNIQUE (order_id, token, serial, price_tb)
);
CREATE INDEX IF NOT EXISTS studies_day ON studies(account_id, created_at);
CREATE TABLE IF NOT EXISTS purchases (
  id          TEXT PRIMARY KEY,
  study_id    TEXT NOT NULL UNIQUE REFERENCES studies(id),
  order_id    TEXT NOT NULL REFERENCES orders(id),
  account_id  TEXT NOT NULL,
  token       TEXT NOT NULL,
  serial      INTEGER NOT NULL,
  price_tb    INTEGER NOT NULL,
  state       TEXT NOT NULL,
  pull_tx     TEXT,
  buy_tx      TEXT,
  sale_code   TEXT,
  deliver_tx  TEXT,
  refund_tx   TEXT,
  attempts    INTEGER NOT NULL DEFAULT 0,
  error       TEXT,
  created_at  INTEGER NOT NULL,
  updated_at  INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS purchases_account ON purchases(account_id, created_at);
CREATE TABLE IF NOT EXISTS events (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  account_id TEXT NOT NULL,
  order_id   TEXT,
  study_id   TEXT,
  type       TEXT NOT NULL,
  data_json  TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  envelope   TEXT,
  hcs_tx     TEXT,
  hcs_seq    INTEGER
);
CREATE INDEX IF NOT EXISTS events_account ON events(account_id, id);
CREATE INDEX IF NOT EXISTS events_pending ON events(hcs_seq) WHERE hcs_seq IS NULL;
CREATE TABLE IF NOT EXISTS watch (
  hour   INTEGER NOT NULL,
  token  TEXT NOT NULL,
  checks INTEGER NOT NULL DEFAULT 0,
  events INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (hour, token)
);
CREATE TABLE IF NOT EXISTS trait_shapes (
  key        TEXT PRIMARY KEY,
  png        BLOB,
  created_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS pictures (
  key        TEXT PRIMARY KEY,
  webp       BLOB NOT NULL,
  created_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS kv (key TEXT PRIMARY KEY, value TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS ai_spend (account_id TEXT NOT NULL, day TEXT NOT NULL, units INTEGER NOT NULL, PRIMARY KEY (account_id, day));
CREATE TABLE IF NOT EXISTS listings (
  id          TEXT PRIMARY KEY,
  account_id  TEXT NOT NULL,
  action      TEXT NOT NULL,
  token       TEXT NOT NULL,
  serial      INTEGER NOT NULL,
  price_tb    INTEGER,
  code        TEXT NOT NULL,
  tx_id       TEXT,
  state       TEXT NOT NULL,
  error       TEXT,
  created_at  INTEGER NOT NULL,
  updated_at  INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS listings_account ON listings(account_id, token, serial);
CREATE TABLE IF NOT EXISTS chats (
  id          TEXT PRIMARY KEY,
  account_id  TEXT NOT NULL,
  title       TEXT NOT NULL,
  body        TEXT NOT NULL,
  created_at  INTEGER NOT NULL,
  updated_at  INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS chats_account ON chats(account_id, updated_at);
CREATE TABLE IF NOT EXISTS chat_fees (
  chat_id     TEXT PRIMARY KEY,
  account_id  TEXT NOT NULL,
  tx          TEXT,
  state       TEXT NOT NULL,
  closed      INTEGER NOT NULL DEFAULT 0,
  created_at  INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS public_record (
  key         TEXT PRIMARY KEY,
  purchase_id TEXT NOT NULL,
  message     TEXT NOT NULL,
  hcs_tx      TEXT,
  hcs_seq     INTEGER,
  created_at  INTEGER NOT NULL
);
`;

export function openDb(path) {
  if (path !== ':memory:') mkdirSync(dirname(path), { recursive: true });
  const raw = new DatabaseSync(path);
  raw.exec('PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 5000;');
  raw.exec(SCHEMA);
  // Added after the first databases were in use.
  const addColumn = (table, column, type) => {
    if (!raw.prepare(`PRAGMA table_info(${table})`).all().some((c) => c.name === column)) raw.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${type}`);
  };
  addColumn('orders', 'market_json', 'TEXT');
  addColumn('orders', 'hidden', 'INTEGER NOT NULL DEFAULT 0');
  addColumn('purchases', 'tries', 'INTEGER NOT NULL DEFAULT 1');
  addColumn('chats', 'named', 'INTEGER NOT NULL DEFAULT 0');
  addColumn('listings', 'skip', 'INTEGER NOT NULL DEFAULT 0');
  addColumn('orders', 'chat_id', 'TEXT');

  const cache = new Map();
  const prepare = (sql) => {
    if (!cache.has(sql)) cache.set(sql, raw.prepare(sql));
    return cache.get(sql);
  };

  const db = {
    get: (sql, ...args) => prepare(sql).get(...args),
    all: (sql, ...args) => prepare(sql).all(...args),
    run: (sql, ...args) => prepare(sql).run(...args),
    insert(table, row) {
      const cols = Object.keys(row);
      return prepare(
        `INSERT INTO ${table} (${cols.join(',')}) VALUES (${cols.map(() => '?').join(',')})`,
      ).run(...cols.map((c) => row[c] ?? null));
    },
    /** Runs a synchronous function inside a transaction. */
    tx(fn) {
      raw.exec('BEGIN IMMEDIATE');
      try {
        const result = fn();
        raw.exec('COMMIT');
        return result;
      } catch (err) {
        raw.exec('ROLLBACK');
        throw err;
      }
    },
    getKv: (key) => prepare('SELECT value FROM kv WHERE key = ?').get(key)?.value ?? null,
    setKv: (key, value) =>
      prepare('INSERT INTO kv VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value').run(
        key,
        String(value),
      ),
    close: () => raw.close(),
  };
  return db;
}
