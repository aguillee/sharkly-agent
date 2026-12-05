import test from 'node:test';
import assert from 'node:assert/strict';
import { loadConfig } from '../config.js';
import { hbarToTinybar } from '../hbar.js';

const base = {
  SENTX_API_KEY: 'x',
  ANTHROPIC_API_KEY: 'x',
  MASTER_KEY: 'ab'.repeat(32),
  AGENT_ACCOUNT_ID: '0.0.1001',
};

test('dry run is the default and needs no private key', () => {
  const config = loadConfig(base);
  assert.equal(config.dryRun, true);
  assert.equal(config.model, 'claude-opus-5-5');
  assert.equal(config.studyModel, 'claude-sonnet-5-5');
});

test('real mode demands the agent key, SentX affiliate access and https', () => {
  assert.throws(() => loadConfig({ ...base, DRY_RUN: 'false' }), /AGENT_PRIVATE_KEY/);
  const real = {
    ...base,
    DRY_RUN: 'false',
    AGENT_PRIVATE_KEY: 'x',
    SENTX_AFFILIATE_KEY: 'x',
    HEDERA_AFFILIATE_ACCOUNT_ID: '0.0.2',
    HEDERA_AFFILIATE_PRIVATE_KEY: 'x',
  };
  assert.throws(() => loadConfig({ ...real, PUBLIC_URL: 'http://example.com' }), /https/);
  assert.throws(() => loadConfig({ ...real, PUBLIC_URL: 'http://localhost.example.com' }), /https/);
  assert.equal(loadConfig({ ...real, PUBLIC_URL: 'http://localhost:3000' }).dryRun, false);
  const live = loadConfig({ ...real, PUBLIC_URL: 'https://example.com' });
  assert.equal(live.dryRun, false);
  assert.notEqual(live.dbPath, loadConfig(base).dbPath, 'a simulated order must not carry over to real money');
});

test('a bad limit or master key stops the server instead of being ignored', () => {
  assert.throws(() => loadConfig({ ...base, MAX_HBAR_PER_PURCHASE: '-5' }), /positive/);
  assert.throws(() => loadConfig({ ...base, MASTER_KEY: 'short' }), /64 hex/);
});

test('HBAR converts to whole tinybars', () => {
  assert.equal(hbarToTinybar(0.1 + 0.2), 30_000_000);
  assert.throws(() => hbarToTinybar('abc'));
  assert.throws(() => hbarToTinybar(-1));
});
