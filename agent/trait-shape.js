// The exact shape of a trait inside its pictures. Most collections stack layers on
// one canvas, so the pixels of a trait repeat in every NFT that has it and change in
// the rest. Comparing both groups gives its silhouette without any AI.

import sharp from 'sharp';
import { sameTrait } from './traits.js';

const SIZE = 480;
const WITH = 12;
const WITHOUT = 20;
const CLOSE = 30; // how far two colours can be and still count as the same
const DARK = [5, 20, 27, 200];

/** Spread over the list, so one drop or one seller does not fill the sample. */
const sample = (list, n) => (list.length <= n ? list : Array.from({ length: n }, (_, i) => list[Math.floor((i * list.length) / n)]));

const pixels = (buffer) =>
  sharp(buffer).resize(SIZE, SIZE, { fit: 'fill' }).flatten({ background: '#808080' }).removeAlpha().raw().toBuffer();

const distance = (a, i, r, g, b) => Math.max(Math.abs(a[i] - r), Math.abs(a[i + 1] - g), Math.abs(a[i + 2] - b));

const median = (values) => values.sort((a, b) => a - b)[values.length >> 1];

/** 1 where the pixel belongs to the trait. Both lists hold raw RGB pictures of size × size. */
export function commonShape(withIt, withoutIt, size = SIZE) {
  const mask = new Uint8Array(size * size);
  const steady = new Uint8Array(size * size); // same in most of those that have it
  for (let p = 0; p < mask.length; p++) {
    const i = p * 3;
    const [r, g, b] = [0, 1, 2].map((c) => median(withIt.map((a) => a[i + c])));
    const inside = withIt.filter((a) => distance(a, i, r, g, b) <= CLOSE).length / withIt.length;
    if (inside < 0.6) continue;
    steady[p] = 1;
    const outside = withoutIt.filter((a) => distance(a, i, r, g, b) <= CLOSE).length / withoutIt.length;
    if (inside >= 0.7 && outside <= 0.4) mask[p] = 1;
  }
  return clean(mask, steady, size);
}

function grow(mask, size, radius, value) {
  let from = mask;
  for (let n = 0; n < radius; n++) {
    const to = from.slice();
    for (let y = 0; y < size; y++) {
      for (let x = 0; x < size; x++) {
        const p = y * size + x;
        if (from[p] === value) continue;
        if ((x && from[p - 1] === value) || (x < size - 1 && from[p + 1] === value) || (y && from[p - size] === value) || (y < size - 1 && from[p + size] === value)) to[p] = value;
      }
    }
    from = to;
  }
  return from;
}

/** Groups of touching pixels with the same value: [{ value, cells, edge }]. */
function regions(mask, size) {
  const seen = new Uint8Array(mask.length);
  const found = [];
  for (let start = 0; start < mask.length; start++) {
    if (seen[start]) continue;
    const value = mask[start];
    const cells = [start];
    let edge = false;
    seen[start] = 1;
    for (let k = 0; k < cells.length; k++) {
      const p = cells[k];
      const x = p % size;
      const y = (p - x) / size;
      if (!x || !y || x === size - 1 || y === size - 1) edge = true;
      const visit = (q) => {
        if (seen[q] || mask[q] !== value) return;
        seen[q] = 1;
        cells.push(q);
      };
      if (x) visit(p - 1);
      if (x < size - 1) visit(p + 1);
      if (y) visit(p - size);
      if (y < size - 1) visit(p + size);
    }
    found.push({ value, cells, edge });
  }
  return found;
}

/** Drops specks, joins what lines and shadows split, and fills the holes. */
function clean(mask, steady, size) {
  const solid = grow(grow(mask, size, 1, 0), size, 1, 1); // specks out
  const joined = grow(grow(solid, size, 4, 1), size, 4, 0); // gaps in
  // What joining adds has to belong to the picture too, or the background would leak in.
  let shape = joined.map((v, p) => (v && (mask[p] || steady[p]) ? 1 : 0));
  shape = grow(grow(shape, size, 1, 0), size, 1, 1);
  const parts = regions(shape, size);
  const largest = Math.max(0, ...parts.filter((r) => r.value).map((r) => r.cells.length));
  for (const { value, cells, edge } of parts) {
    if (value && cells.length < largest * 0.1) for (const p of cells) shape[p] = 0;
    if (!value && !edge && cells.length < size * size * 0.02) for (const p of cells) shape[p] = 1;
  }
  return shape;
}

export function createTraitShapes({ db, market, fetchPicture, now = Date.now }) {
  const working = new Map();

  const load = async (list) =>
    (await Promise.all(list.map((n) => fetchPicture(n.image, { width: SIZE }).then((p) => p && pixels(p.data)).catch(() => null)))).filter(Boolean);

  async function compute({ token, type, value }) {
    const has = (nft) => nft.attributes.some((a) => sameTrait(a.type, type) && sameTrait(a.value, value));
    const nfts = (await market.getNftSample(token, { has, enough: WITH })).filter((n) => n.image);
    const groups = [[nfts.filter(has), WITH, 3], [nfts.filter((n) => !has(n)), WITHOUT, 5]];
    if (groups.some(([list, , least]) => list.length < least)) return null;
    const [a, b] = await Promise.all(groups.map(([list, n]) => load(sample(list, n))));
    // Pictures that did not arrive say nothing about the trait, so it is worth another try later.
    if (a.length < 3 || b.length < 5) throw new Error(`the pictures of "${type}: ${value}" in ${token} did not arrive`);
    const shape = commonShape(a, b);
    const share = shape.reduce((n, v) => n + v, 0) / shape.length;
    // Almost nothing or almost everything: these pictures are not made of layers.
    if (share < 0.002 || share > 0.8) return null;
    return draw(shape);
  }

  /** A dark veil with the shape of the trait cut out. */
  async function draw(shape) {
    const alpha = Buffer.from(shape.map((v) => (v ? 0 : 255)));
    const soft = await sharp(alpha, { raw: { width: SIZE, height: SIZE, channels: 1 } }).resize(SIZE * 2, SIZE * 2, { kernel: 'cubic' }).blur(1.6).extractChannel(0).raw().toBuffer();
    const veil = Buffer.alloc(soft.length * 4);
    for (let p = 0; p < soft.length; p++) {
      veil[p * 4] = DARK[0];
      veil[p * 4 + 1] = DARK[1];
      veil[p * 4 + 2] = DARK[2];
      veil[p * 4 + 3] = Math.round((soft[p] * DARK[3]) / 255);
    }
    return sharp(veil, { raw: { width: SIZE * 2, height: SIZE * 2, channels: 4 } }).png({ compressionLevel: 9 }).toBuffer();
  }

  return {
    /** The veil as a PNG, or null when the trait cannot be separated. Computed once. */
    async get({ token, type, value }) {
      const key = JSON.stringify([token, type, value]);
      const saved = db.get('SELECT png FROM trait_shapes WHERE key = ?', key);
      if (saved) return saved.png && Buffer.from(saved.png);
      if (!working.has(key)) {
        working.set(key, compute({ token, type, value })
          .then((png) => (db.run('INSERT OR REPLACE INTO trait_shapes VALUES (?, ?, ?)', key, png, now()), png))
          .finally(() => working.delete(key)));
      }
      return working.get(key);
    },
  };
}
