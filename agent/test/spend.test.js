import test from 'node:test';
import assert from 'node:assert/strict';
import { openDb } from '../db.js';
import { createSpend, unitsOf } from '../spend.js';

test('output weighs more than input, and cached input much less', () => {
  assert.equal(unitsOf({ input: 1000, output: 100, cached: 10_000 }), 2500);
  assert.equal(unitsOf(undefined), 0);
});

test('an account stops at its daily share, and everyone stops at the server budget', () => {
  const db = openDb(':memory:');
  let time = Date.parse('2026-12-05T10:00:00Z');
  const spend = createSpend({ db, limits: { aiUnitsPerUserDay: 1000, aiUnitsPerDay: 1500 }, now: () => time });
  spend.check('0.0.1');
  spend.add('0.0.1', { input: 1000 });
  assert.throws(() => spend.check('0.0.1'), /your account/);
  spend.check('0.0.2');
  spend.add('0.0.2', { input: 500 });
  assert.throws(() => spend.check('0.0.3'), /for everyone/);
  // A new day starts clean.
  time += 86_400_000;
  spend.check('0.0.1');
});
