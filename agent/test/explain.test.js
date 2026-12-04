import test from 'node:test';
import assert from 'node:assert/strict';
import { explainLookup } from '../explain.js';
import { listingDepth, summarizeSales, tradingPatterns } from '../stats.js';

test('each lookup is reduced to figures, and missing data never breaks it', () => {
  const now = Date.parse('2026-12-04T12:00:00Z');
  const sales = [{ hbar: 60, at: '2026-12-03T10:00:00Z', buyer: 'a', seller: 'b', via: 'listing' }];
  const seen = Object.fromEntries(explainLookup('get_recent_sales', { summary: summarizeSales(sales, now), patterns: tradingPatterns(sales), latest: sales }));
  assert.equal(seen['Middle price, 30 days'], '60 HBAR');
  assert.equal(seen['Bought by the top buyer'], '100 %');
  const depth = Object.fromEntries(explainLookup('get_listing_depth', listingDepth([{ priceTinybar: 7e9, seller: 'b' }], 60)));
  assert.equal(depth['At this price or less'], '0');
  const blocks = [{ type: 'text', text: JSON.stringify({ matches: [{ type: 'Ropa', value: 'x', count: 53, listed: 3, floor: 290 }] }) }];
  assert.deepEqual(explainLookup('show_trait', { blocks }).at(-1), ['Cheapest', '290 HBAR']);
  assert.deepEqual(explainLookup('get_recent_sales', null), []);
  assert.deepEqual(explainLookup('other', {}), []);
});
