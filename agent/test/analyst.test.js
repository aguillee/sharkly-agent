import test from 'node:test';
import assert from 'node:assert/strict';
import { createAnalyst, decide } from '../analyst.js';
import { hbarToTinybar } from '../hbar.js';
import { listingDepth, percentile, summarizeSales, tradingPatterns } from '../stats.js';

const spec = { maxPriceTinybar: hbarToTinybar(100), minDiscountPercent: 10, traits: [] };
const listing = { token: '0.0.1', serial: 1, priceTinybar: hbarToTinybar(90) };
const study = { verdict: 'buy', valueLowHbar: 100, valueHighHbar: 130, confidencePercent: 80 };

test('buys only when verdict, confidence and price agree', () => {
  assert.equal(decide({ study, spec, listing }).buy, true);
  const reason = (change) => decide({ study: { ...study, ...change }, spec, listing }).reason;
  assert.equal(reason({ verdict: 'skip' }), 'analyst_skipped');
  assert.equal(reason({ confidencePercent: 49 }), 'low_confidence');
  assert.equal(reason({ valueLowHbar: 99 }), 'not_cheap_enough');
  assert.equal(reason({ valueHighHbar: 50 }), 'incoherent_value');
  assert.equal(reason({ valueLowHbar: 0 }), 'incoherent_value');
  const expensive = { ...listing, priceTinybar: hbarToTinybar(101) };
  assert.equal(decide({ study: { ...study, valueLowHbar: 900, valueHighHbar: 950 }, spec, listing: expensive }).reason, 'too_expensive');
});

test('a 0 % discount accepts a fair price, not an inflated one', () => {
  const fair = { ...spec, minDiscountPercent: 0 };
  const at = (hbar) => decide({ study: { ...study, valueLowHbar: 90, valueHighHbar: 100, confidencePercent: 60 }, spec: fair, listing: { ...listing, priceTinybar: hbarToTinybar(hbar) } });
  assert.equal(at(95).buy, true);
  assert.equal(at(96).reason, 'not_cheap_enough');
});

test('a value inflated by text in the NFT never beats what the collection really sells for', () => {
  // The model was told the NFT is worth 900; the month's real sales say 80 at most.
  const fooled = { ...study, valueLowHbar: 900, valueHighHbar: 950, evidence: { highestSaleHbar: 80, cheapestListedHbar: null } };
  assert.equal(decide({ study: fooled, spec, listing }).reason, 'above_real_prices');
  const noSales = { ...study, evidence: { highestSaleHbar: null, cheapestListedHbar: 85 } };
  assert.equal(decide({ study: noSales, spec, listing }).reason, 'above_real_prices');
  assert.equal(decide({ study: { ...study, evidence: { highestSaleHbar: 95, cheapestListedHbar: null } }, spec, listing }).buy, true);
});

test('statistics', () => {
  assert.equal(percentile([1, 2, 3, 4], 0.5), 2.5);
  assert.equal(percentile([], 0.5), null);
  const now = Date.parse('2026-12-04T00:00:00Z');
  const sale = (hbar, at, seller, buyer) => ({ hbar, at, seller, buyer, via: 'listing' });
  const sales = [
    sale(10, '2026-12-03T00:00:00Z', 'a', 'b'),
    sale(12, '2026-11-20T00:00:00Z', 'b', 'a'),
    sale(50, '2026-09-01T00:00:00Z', 'c', 'd'),
  ];
  const summary = summarizeSales(sales, now);
  assert.equal(summary.last7Days.sales, 1);
  assert.equal(summary.last30Days.medianHbar, 11);
  assert.equal(tradingPatterns(sales).salesBetweenWalletsThatAlsoTradedBackPercent, 67);
  assert.equal(tradingPatterns([]).topBuyerSharePercent, 0);
  const listings = [80, 90, 95, 200].map((h) => ({ priceTinybar: hbarToTinybar(h), seller: 'x' }));
  const depth = listingDepth(listings, 90);
  assert.equal(depth.listedAtOrBelowThisPrice, 2);
  assert.equal(depth.listedUpTo10PercentAbove, 3);
});

test('each lookup is reported with its reason', async () => {
  const steps = [];
  const llm = {
    run: async ({ tools, onCall }) => {
      const input = { why: 'ver la tendencia' };
      onCall({ tool: 'get_collection_trend', input, result: await tools.get_collection_trend.run(input) });
      return { answer: { verdict: 'skip' }, usage: {} };
    },
  };
  const analyst = createAnalyst({ llm, market: { getCollection: async () => ({ floor: 90 }) } });
  await analyst.study({ spec, ruleText: 'x', listing, onStep: (s) => steps.push(s) });
  assert.deepEqual(steps, [{ tool: 'get_collection_trend', why: 'ver la tendencia', input: {}, result: { floor: 90 }, error: undefined }]);
});
