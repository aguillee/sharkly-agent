import test from 'node:test';
import assert from 'node:assert/strict';
import { createRules } from '../rules.js';
import { quickReject, traitReject } from '../filter.js';
import { createLlm, LlmError } from '../llm.js';
import { z } from 'zod';
import { hbarToTinybar } from '../hbar.js';

const NOW = Date.parse('2026-12-04T12:00:00Z');
const config = { limits: { perPurchaseTinybar: hbarToTinybar(200), maxOrderDays: 90 } };
const okToken = { type: 'NON_FUNGIBLE_UNIQUE', name: 'PIN', custom_fees: { royalty_fees: [], fixed_fees: [] } };
const order = {
  token: '0.0.1236771', maxPriceHbar: 90, quantity: 1, traits: [], maxRarityRank: null,
  minDiscountPercent: null, expiresOn: null, preferences: null,
};
const build = ({ token = okToken, answer } = {}) =>
  createRules({
    config,
    now: () => NOW,
    mirror: { getToken: async () => token },
    market: {
      getCollection: async () => ({ name: 'Earthlings - EARTH-PIN', image: null, slug: 'pin' }),
      getTraits: async () => [{ type: 'Edition', values: [{ value: 'Classic' }, { value: 'Gold' }] }],
    },
    llm: { run: async () => ({ answer }) },
  });

test('a plain order gets safe defaults', async () => {
  const spec = await build().validate(order);
  assert.equal(spec.maxPriceTinybar, hbarToTinybar(90));
  assert.equal(spec.minDiscountPercent, 10);
  assert.equal(spec.expiresAt, NOW + 30 * 86_400_000);
});

test('server limits win over whatever the model answers', async () => {
  const { validate } = build();
  await assert.rejects(validate({ ...order, maxPriceHbar: 201 }), /limited to 200/);
  await assert.rejects(validate({ ...order, maxPriceHbar: 0 }), /above zero/);
  await assert.rejects(validate({ ...order, quantity: 50 }), /between 1 and 10/);
  await assert.rejects(validate({ ...order, expiresOn: '2026-12-01' }), /in the future/);
  await assert.rejects(validate({ ...order, expiresOn: '2028-01-01' }), /90 days/);
  await assert.rejects(validate({ ...order, minDiscountPercent: -5 }), /discount/);
});

test('traits must exist and are stored with their exact spelling', async () => {
  const spec = await build().validate({ ...order, traits: [{ type: 'edition', values: ['gold'] }] });
  assert.deepEqual(spec.traits, [{ type: 'Edition', values: ['Gold'] }]);
  await assert.rejects(build().validate({ ...order, traits: [{ type: 'Edition', values: ['Platinum'] }] }), /does not exist/);
  await assert.rejects(build().validate({ ...order, traits: [{ type: 'Edition', values: [] }] }), /does not exist/);
});

test('a fallback fee collection is explained, not bought', async () => {
  const token = { ...okToken, custom_fees: { fixed_fees: [], royalty_fees: [{ amount: { numerator: 1, denominator: 10 }, fallback_fee: { amount: 1 } }] } };
  const result = await build({ token, answer: { status: 'ready', message: 'ok', order } }).interpret([{ role: 'user', text: 'x' }]);
  assert.equal(result.status, 'unsupported');
  assert.match(result.message, /fallback royalty/);
});

test('the filter discards without calling the model', async () => {
  const spec = await build().validate({ ...order, traits: [{ type: 'Edition', values: ['Gold'] }], maxRarityRank: 100 });
  const listing = { token: order.token, serial: 1, priceTinybar: hbarToTinybar(80) };
  assert.equal(quickReject(spec, listing, NOW), null);
  assert.equal(quickReject(spec, { ...listing, priceTinybar: hbarToTinybar(90.01) }, NOW), 'too_expensive');
  assert.equal(quickReject(spec, { ...listing, priceTinybar: null }, NOW), 'not_hbar');
  assert.equal(quickReject(spec, { ...listing, token: '0.0.9' }, NOW), 'other_collection');
  assert.equal(quickReject(spec, listing, spec.expiresAt), 'expired');
  const nft = { attributes: [{ type: 'Edition', value: 'gold' }], rarityRank: 50 };
  assert.equal(traitReject(spec, nft), null);
  assert.equal(traitReject(spec, { ...nft, rarityRank: null }), 'not_rare_enough');
  assert.equal(traitReject(spec, { ...nft, attributes: [] }), 'traits_do_not_match');
  assert.equal(traitReject(spec, null), 'unknown_traits');
});

test('the model loop runs tools, reports errors back and validates the answer', async () => {
  const usage = { input_tokens: 1, output_tokens: 1 };
  const replies = [
    { stop_reason: 'tool_use', usage, content: [{ type: 'tool_use', id: 'a', name: 'ping', input: { n: 2 } }, { type: 'tool_use', id: 'b', name: 'ping', input: {} }] },
    { stop_reason: 'end_turn', usage, content: [{ type: 'text', text: '{"ok":true}' }] },
    { stop_reason: 'refusal', usage, content: [] },
  ];
  const requests = [];
  const client = { messages: { create: async (r) => (requests.push(structuredClone({ m: r.messages })), replies.shift()) } };
  const llm = createLlm({ model: 'test', client });
  const calls = [];
  const tools = { ping: { description: '', input: z.object({ n: z.number() }), run: ({ n }) => n * 2 } };
  const args = { system: '', messages: [{ role: 'user', content: 'hi' }], tools, output: z.object({ ok: z.boolean() }), onCall: (c) => calls.push(c) };
  assert.deepEqual((await llm.run(args)).answer, { ok: true });
  const results = requests[1].m.at(-1).content;
  assert.equal(results[0].content, '4');
  assert.equal(results[1].is_error, true);
  assert.equal(calls.length, 2);
  await assert.rejects(llm.run(args), LlmError);
});
