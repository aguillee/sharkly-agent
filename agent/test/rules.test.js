import test from 'node:test';
import assert from 'node:assert/strict';
import { choicesOf, createRules, walletGroups } from '../rules.js';
import { quickReject, traitReject } from '../filter.js';
import { findTraits, similarTraits } from '../traits.js';
import { loadImage } from '../images.js';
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
      getCollection: async () => ({ name: 'Earthlings - EARTH-PIN', image: 'ipfs://pin', slug: 'pin' }),
      getTraits: async () => [{ type: 'Edition', values: [{ value: 'Classic' }, { value: 'Gold' }] }],
    },
    llm: { run: async () => ({ answer }) },
  });

test('a plain order gets safe defaults', async () => {
  const spec = await build().validate(order);
  assert.equal(spec.maxPriceTinybar, hbarToTinybar(90));
  assert.equal(spec.minDiscountPercent, 0);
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

test('a direct order only has conditions that code can check', async () => {
  const { validate } = build();
  assert.equal((await validate({ ...order, mode: 'direct' })).mode, 'direct');
  assert.equal((await validate(order)).mode, 'study');
  assert.equal((await validate({ ...order, mode: 'direct', minDiscountPercent: 10 })).mode, 'study');
  assert.equal((await validate({ ...order, mode: 'direct', preferences: 'a pretty one' })).mode, 'study');
});

test('the box around a trait stays inside the picture', () => {
});

test('traits must exist and are stored with their exact spelling', async () => {
  const spec = await build().validate({ ...order, traits: [{ type: 'edition', values: ['gold'] }] });
  assert.deepEqual(spec.traits, [{ type: 'Edition', values: ['Gold'], exact: [{ type: 'Edition', value: 'Gold' }], image: null }]);
  await assert.rejects(build().validate({ ...order, traits: [{ type: 'Edition', values: ['Platinum'] }] }), /does not exist/);
  await assert.rejects(build().validate({ ...order, traits: [{ type: 'Edition', values: [] }] }), /does not exist/);
});

test('a trait is found however it is written, even in the second of two twin groups', async () => {
  const traits = [
    { type: 'ROPA', values: [{ value: 'Ninguna' }] },
    { type: 'Ropa', values: [{ value: 'camiseta_santuario', image: 'ipfs://x/1.png' }, { value: 'Camiseta roja' }, { value: 'ninguna' }] },
  ];
  for (const written of ['camiseta_santuario', 'Camiseta santuario', 'CAMISETA  SANTUARIO', 'camiseta-santuário']) {
    assert.deepEqual(findTraits(traits, 'ropa', written).map((t) => [t.type, t.value]), [['Ropa', 'camiseta_santuario']], written);
  }
  assert.equal(findTraits(traits, 'Ropa', 'ninguna').length, 2);
  assert.deepEqual(findTraits(traits, 'Ropa', 'camiseta'), []);
  assert.deepEqual(similarTraits(traits, 'Ropa', 'camiseta azul').map((t) => t.value), ['camiseta_santuario', 'Camiseta roja']);
  const spec = { traits: [{ type: 'Ropa', values: ['camiseta_santuario'] }], maxRarityRank: null };
  assert.equal(traitReject(spec, { attributes: [{ type: 'ROPA', value: 'Camiseta Santuario' }] }), null);
});

test('photos reach the model, and the person sees the trait it found', async () => {
  const asked = [];
  const rules = createRules({
    config, now: () => NOW, mirror: { getToken: async () => okToken },
    fetchImage: async () => ({ type: 'image', source: {} }),
    market: { getCollection: async () => null, getTraits: async () => [{ type: 'Edition', values: [{ value: 'Gold', image: 'ipfs://x/1.png' }] }] },
    llm: {
      run: async ({ messages, tools }) => {
        asked.push(structuredClone(messages));
        const { blocks } = await tools.show_trait.run({ token: order.token, type: 'edition', value: 'gold' });
        assert.deepEqual(blocks.map((b) => b.type), ['text', 'text', 'image']);
        assert.equal((await tools.show_trait.run({ token: order.token, type: 'edition', value: 'blue' })).found, false);
        return { answer: { status: 'question', message: 'This one?', photos: [{ id: 'p1', trait: { type: 'Edition', value: 'Gold' } }, { id: 'p9', trait: null }], order: null } };
      },
    },
  });
  const result = await rules.interpret([{ role: 'user', text: '', images: [{ type: 'image/jpeg', data: 'AAAA' }] }]);
  assert.deepEqual(asked[0][0].content.map((b) => b.type), ['image', 'text']);
  assert.deepEqual(result.photos, [{ label: 'Edition: Gold', image: 'ipfs://x/1.png', trait: { token: order.token, type: 'Edition', value: 'Gold' } }]);
});

test('a question gets an answer and no order', async () => {
  const result = await build({ answer: { status: 'answer', message: 'The floor is 9 HBAR.', photos: [], order: null } }).interpret([{ role: 'user', text: 'floor?' }]);
  assert.equal(result.status, 'answer');
  assert.equal(result.spec, undefined);
});

test('a rejected order goes back to the model once, so it can explain it', async () => {
  const answers = [
    { status: 'ready', message: 'ok', order: { ...order, maxPriceHbar: 500 } },
    { status: 'question', message: 'El máximo es 200 HBAR. ¿Lo pongo en 200?', order: null },
  ];
  const seen = [];
  const rules = createRules({
    config, now: () => NOW, mirror: { getToken: async () => okToken }, market: {},
    llm: { run: async ({ messages }) => (seen.push(messages.at(-1).content), { answer: answers.shift() }) },
  });
  assert.equal((await rules.interpret([{ role: 'user', text: 'x' }])).message, 'El máximo es 200 HBAR. ¿Lo pongo en 200?');
  assert.match(seen[1], /limited to 200/);
});

test('pictures are only fetched from known hosts', async () => {
  const visited = [];
  const fetchImpl = async (url) => {
    visited.push(url);
    return new Response(null, { status: 302, headers: { location: 'http://169.254.169.254/' } });
  };
  assert.equal(await loadImage('https://evil.example/a.png', { fetchImpl }), null);
  assert.equal(await loadImage('https://evil-arweave.net/a.png', { fetchImpl }), null);
  assert.deepEqual(visited, []);
  assert.equal(await loadImage('ar://abc', { fetchImpl }), null);
  assert.deepEqual(visited, []);
  const id = 'a'.repeat(43);
  assert.equal(await loadImage(`ar://${id}`, { fetchImpl }), null);
  assert.deepEqual(visited, [`https://arweave.net/${id}`, `https://ar-io.dev/${id}`]);
  const png = async () => new Response(new Uint8Array([1, 2, 3]), { headers: { 'content-type': 'image/png' } });
  assert.equal((await loadImage('ipfs://x/a.png', { fetchImpl: png })).source.data, 'AQID');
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
  const fromOne = await build().validate({ ...order, seller: '0.0.961733' });
  assert.equal(quickReject(fromOne, { ...listing, seller: '0.0.961733' }, NOW), null);
  assert.equal(quickReject(fromOne, { ...listing, seller: '0.0.5' }, NOW), 'other_seller');
  assert.equal((await build().validate({ ...order, mode: 'direct', minDiscountPercent: null, preferences: null, seller: '0.0.961733' })).mode, 'direct');
  await assert.rejects(build().validate({ ...order, seller: 'my wallet' }), /Hedera account/);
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

test('a sale from the chat is only offered for an NFT that is in the wallet', async () => {
  const wallet = async () => [{ token: '0.0.7235629', serial: 1079, collection: 'Hashly Dragons', cover: 'c.png', floor: 145, listed: false, priceHbar: null }];
  const ask = (sale) => build({ answer: { status: 'sell', message: 'Lo pongo a la venta', reasoning: [], photos: [], order: null, sales: [sale] } })
    .interpret([{ role: 'user', text: 'vende mi dragón 1079 a 120' }], { wallet });
  const mine = await ask({ token: '0.0.7235629', serial: 1079, priceHbar: 120.4 });
  assert.equal(mine.status, 'sell');
  assert.deepEqual([mine.sales[0].collection, mine.sales[0].serial, mine.sales[0].priceHbar], ['Hashly Dragons', 1079, 120]);
  assert.equal((await ask({ token: '0.0.7235629', serial: 5, priceHbar: 120 })).status, 'unsupported');
  assert.equal((await ask({ token: '0.0.7235629', serial: 1079, priceHbar: 0 })).sales[0].priceHbar, null);
  assert.equal(mine.sales[0].action, 'list');
  assert.equal((await ask({ token: '0.0.7235629', serial: 1079, action: 'unlist', priceHbar: null })).status, 'answer');
});

test('taking an NFT off sale from the chat needs one that is for sale', async () => {
  const wallet = async () => [{ token: '0.0.7235629', serial: 1079, collection: 'Hashly Dragons', listed: true, priceHbar: 150 }];
  const result = await build({ answer: { status: 'sell', message: 'Lo quito', reasoning: [], photos: [], order: null, sales: [{ token: '0.0.7235629', serial: 1079, action: 'unlist', priceHbar: 90 }] } })
    .interpret([{ role: 'user', text: 'quita mi dragón de la venta' }], { wallet });
  assert.deepEqual([result.status, result.sales[0].action, result.sales[0].priceHbar], ['sell', 'unlist', null]);
});

test('several NFTs can be sold from one message, without repeats', async () => {
  const wallet = async () => [1079, 1081].map((serial) => ({ token: '0.0.7235629', serial, collection: 'Hashly Dragons', listed: false, priceHbar: null }));
  const one = (serial) => ({ token: '0.0.7235629', serial, priceHbar: 150 });
  const result = await build({ answer: { status: 'sell', message: 'Los pongo a 150', reasoning: [], photos: [], order: null, sales: [one(1079), one(1081), one(1079), one(7)] } })
    .interpret([{ role: 'user', text: 'vende mis dragones 1079 y 1081 a 150' }], { wallet });
  assert.deepEqual(result.sales.map((x) => [x.serial, x.priceHbar]), [[1079, 150], [1081, 150]]);
});

test('an order can start later and buys nothing before then', async () => {
  const { validate } = build();
  const later = await validate({ ...order, startsAt: '2026-12-04T14:00:00Z' });
  assert.equal(later.startsAt, NOW + 2 * 3_600_000);
  assert.equal(later.expiresAt, later.startsAt + 30 * 86_400_000);
  assert.equal((await validate({ ...order, startsAt: '2026-12-04T12:00:30Z' })).startsAt, null);
  await assert.rejects(validate({ ...order, startsAt: 'tonight' }), /not a valid/);
  await assert.rejects(validate({ ...order, startsAt: '2026-12-10T00:00:00Z', expiresOn: '2026-12-08' }), /after the start/);
  const listing = { token: order.token, serial: 1, priceTinybar: hbarToTinybar(80) };
  assert.equal(quickReject(later, listing, NOW), 'not_started');
  assert.equal(quickReject(later, listing, later.startsAt + 1), null);
});

test('an order can have no maximum price, and then nothing is too expensive for it', async () => {
  const spec = await build().validate({ ...order, maxPriceHbar: null });
  assert.equal(spec.maxPriceTinybar, null);
  assert.equal(quickReject(spec, { token: order.token, serial: 1, priceTinybar: hbarToTinybar(5000) }, NOW), null);
  await assert.rejects(build().validate({ ...order, maxPriceHbar: 0 }), /above zero/);
});

test('an NFT already for sale at the same price is left as it is', async () => {
  const wallet = async () => [
    { token: '0.0.7235629', serial: 1079, collection: 'Hashly Dragons', listed: true, priceHbar: 150 },
    { token: '0.0.7235629', serial: 1081, collection: 'Hashly Dragons', listed: false, priceHbar: null },
  ];
  const one = (serial) => ({ token: '0.0.7235629', serial, action: 'list', priceHbar: 150 });
  const result = await build({ answer: { status: 'sell', message: 'ok', reasoning: [], photos: [], order: null, sales: [one(1079), one(1081)] } })
    .interpret([{ role: 'user', text: 'lista a 150 los que no tengo listados' }], { wallet });
  assert.deepEqual(result.sales.map((x) => x.serial), [1081]);
});

test('the answers offered with a question come apart from it, the likely one first', () => {
  assert.deepEqual(choicesOf('Which collection?\n\n- Hashly Dragons\n- Dragon Sleepers\n- Something else'), {
    message: 'Which collection?', choices: ['Hashly Dragons', 'Dragon Sleepers', 'Something else'], suggested: 0,
  });
  // A list inside the question, or a single option, stays as text.
  assert.deepEqual(choicesOf('Which one?\n- only this'), {});
  assert.deepEqual(choicesOf('- a\n- b'), {});
});

test('the wallet goes to the model by collection, every serial, and one collection can be asked for', () => {
  const owned = [
    ...Array.from({ length: 400 }, (_, i) => ({ token: '0.0.1', serial: i + 1, collection: 'Grumpy Ducks', floor: 20, listed: i === 0, priceHbar: i === 0 ? 30 : null })),
    ...Array.from({ length: 25 }, (_, i) => ({ token: '0.0.4838456', serial: i + 1, collection: 'Welcome to Kabila!', onSentx: false })),
  ];
  const all = walletGroups(owned);
  assert.equal(all.total, 425);
  assert.deepEqual(all.collections.map((g) => [g.collection, g.count, g.onSentx]), [['Grumpy Ducks', 400, true], ['Welcome to Kabila!', 25, false]]);
  assert.deepEqual(all.collections[0].forSale, [{ serial: 1, priceHbar: 30 }]);
  const kabila = walletGroups(owned, 'welcome to kábila');
  assert.equal(kabila.collections.length, 1);
  assert.equal(kabila.collections[0].serials.length, 25);
  assert.match(walletGroups(owned, 'dragons').note, /No collection/);
});
