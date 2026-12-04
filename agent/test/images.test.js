import test from 'node:test';
import assert from 'node:assert/strict';
import sharp from 'sharp';
import { openDb } from '../db.js';
import { createPictures } from '../images.js';
import { commonShape, createTraitShapes } from '../trait-shape.js';

const SIZE = 60;
const COLOURS = [[200, 40, 40], [40, 200, 40], [40, 40, 200], [200, 200, 40], [200, 40, 200], [40, 200, 200]];
const inside = (x, y, [x0, y0, x1, y1]) => x >= x0 && x < x1 && y >= y0 && y < y1;
const BODY = [15, 10, 45, 60];
const SHIRT = [15, 40, 45, 60];

/** A character on a plain background: its body changes colour, and its shirt is the trait. */
function drawing(i, shirt) {
  const raw = Buffer.alloc(SIZE * SIZE * 3);
  for (let y = 0; y < SIZE; y++) {
    for (let x = 0; x < SIZE; x++) {
      const colour = inside(x, y, SHIRT) ? shirt : inside(x, y, BODY) ? COLOURS[i % 6] : COLOURS[(i + 2) % 6].map((c) => c / 2 + 120);
      raw.set(colour, (y * SIZE + x) * 3);
    }
  }
  return raw;
}
const BLACK = [10, 10, 10];
const withIt = Array.from({ length: 12 }, (_, i) => drawing(i, BLACK));
const withoutIt = Array.from({ length: 12 }, (_, i) => drawing(i, COLOURS[(i + 3) % 6]));
const png = (raw) => sharp(raw, { raw: { width: SIZE, height: SIZE, channels: 3 } }).resize(480, 480, { kernel: 'nearest' }).png().toBuffer();

test('the shape of a trait is what its pictures share and the others do not', () => {
  const shape = commonShape(withIt, withoutIt, SIZE);
  let wrong = 0;
  for (let y = 0; y < SIZE; y++) for (let x = 0; x < SIZE; x++) if (Boolean(shape[y * SIZE + x]) !== inside(x, y, SHIRT)) wrong++;
  assert.ok(wrong <= 8, `${wrong} pixels out of place`);
});

test('the veil is dark outside the trait, clear inside, and made once', async () => {
  const db = openDb(':memory:');
  const pictures = new Map([...withIt, ...withoutIt].map((raw, i) => [`pic${i}`, raw]));
  let samples = 0;
  const market = {
    getTraits: async () => [{ type: 'Clothes', values: [{ value: 'black_shirt', count: 12 }, { value: 'one_off', count: 1 }] }],
    getNftSample: async () => (samples++, [...pictures.keys()].map((image, i) => ({ image, attributes: [{ type: 'Clothes', value: i < 12 ? 'black_shirt' : 'other' }] }))),
  };
  const shapes = createTraitShapes({ db, market, fetchPicture: async (image) => ({ data: await png(pictures.get(image)) }) });
  const ask = { token: '0.0.7', type: 'clothes', value: 'Black shirt' };
  const { data, info } = await sharp(await shapes.get(ask)).raw().toBuffer({ resolveWithObject: true });
  const alpha = (x, y) => data[(Math.round((y / SIZE) * info.height) * info.width + Math.round((x / SIZE) * info.width)) * 4 + 3];
  assert.equal(alpha(30, 50), 0);
  assert.ok(alpha(30, 20) > 180 && alpha(5, 50) > 180);
  await shapes.get(ask);
  assert.equal(samples, 1);
  assert.equal(await shapes.get({ ...ask, value: 'one_off' }), null);
});

test('a picture that did not arrive is asked for again later', async () => {
  const db = openDb(':memory:');
  const market = {
    getTraits: async () => [{ type: 'Clothes', values: [{ value: 'black_shirt', count: 12 }] }],
    getNftSample: async () => Array.from({ length: 24 }, (_, i) => ({ image: `p${i}`, attributes: [{ type: 'Clothes', value: i < 12 ? 'black_shirt' : 'other' }] })),
  };
  const shapes = createTraitShapes({ db, market, fetchPicture: async () => null });
  await assert.rejects(shapes.get({ token: '0.0.7', type: 'Clothes', value: 'black_shirt' }), /did not arrive/);
  assert.equal(db.get('SELECT COUNT(*) n FROM trait_shapes').n, 0);
});

test('Arweave pictures are made small, also inside a web form, and kept', async () => {
  const original = await png(withIt[0]);
  const form = Buffer.concat([Buffer.from('--abc\r\ncontent-disposition: form-data;name="content-type"\r\n\r\nimage/png\r\n--abc\r\ncontent-disposition: inline\r\n\r\n'), original, Buffer.from('\r\n--abc--')]);
  let visits = 0;
  const pictures = createPictures({ db: openDb(':memory:'), fetchImpl: async () => (visits++, new Response(form, { headers: { 'content-type': 'multipart/form-data' } })) });
  const source = `ar://${'a'.repeat(43)}`;
  const picture = await pictures(source, { width: 480 });
  assert.equal(picture.type, 'image/webp');
  assert.equal((await sharp(picture.data).metadata()).width, 480);
  await pictures(source, { width: 480 });
  assert.equal(visits, 1);
});
