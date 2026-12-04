// Pictures of NFTs, for the model, for the page and to find the shape of a trait.
// The addresses come from third parties, so only known image hosts are ever contacted.

import sharp from 'sharp';
import { arweaveId, imageUrl, PICTURE_WIDTHS } from '../web/src/image-url.js';

const HOSTS = /^(?:sentx|sentx-blob|sentx-nftstorage|hashinals-sentx)\.b-cdn\.net$|^blob\.sentx\.io$|(?:^|\.)(?:arweave\.net|ar-io\.dev)$/;
const TYPES = ['image/jpeg', 'image/png', 'image/webp', 'image/gif'];
const MAX_BYTES = 3_000_000;
const MAX_ORIGINAL_BYTES = 20_000_000;
const KEEP_MS = 60 * 86_400_000;

async function download(url, { fetchImpl, maxBytes, timeoutMs }) {
  try {
    for (let hop = 0; url && hop < 4; hop++) {
      const { protocol, hostname } = new URL(url);
      if (protocol !== 'https:' || !HOSTS.test(hostname)) return null;
      const res = await fetchImpl(url, { redirect: 'manual', signal: AbortSignal.timeout(timeoutMs) });
      if (res.status >= 300 && res.status < 400) {
        url = new URL(res.headers.get('location'), url).href;
        continue;
      }
      if (!res.ok || Number(res.headers.get('content-length') ?? 0) > maxBytes) {
        await res.body?.cancel();
        return null;
      }
      const chunks = [];
      let size = 0;
      for await (const chunk of res.body) {
        size += chunk.length;
        if (size > maxBytes) return null;
        chunks.push(chunk);
      }
      return { type: res.headers.get('content-type')?.split(';')[0], data: Buffer.concat(chunks) };
    }
  } catch {
    // A picture is a help, never a requirement.
  }
  return null;
}

const STARTS = [Buffer.from([0xff, 0xd8, 0xff]), Buffer.from([0x89, 0x50, 0x4e, 0x47]), Buffer.from('GIF8'), Buffer.from('RIFF')];

/** Some files were uploaded to Arweave inside a web form, with its headers before the picture. */
export function skipFormHeader(data) {
  if (data.subarray(0, 2).toString() !== '--') return data;
  const found = STARTS.map((bytes) => data.subarray(0, 4000).indexOf(bytes)).filter((at) => at > 0);
  return found.length ? data.subarray(Math.min(...found)) : data;
}

/** Arweave serves the original, often of several MB, so it is made smaller here. */
async function fromArweave(id, width, fetchImpl) {
  for (const host of ['arweave.net', 'ar-io.dev']) {
    const file = await download(`https://${host}/${id}`, { fetchImpl, maxBytes: MAX_ORIGINAL_BYTES, timeoutMs: 30_000 });
    if (!file) continue;
    try {
      return { type: 'image/webp', data: await sharp(skipFormHeader(file.data)).resize({ width, withoutEnlargement: true }).webp({ quality: 84 }).toBuffer() };
    } catch {
      // Not a picture, or cut half way. The other gateway may have it complete.
    }
  }
  return null;
}

/** { type, data } of a picture, or null when it cannot be used. */
export async function fetchPicture(source, { width, fetchImpl = fetch } = {}) {
  const id = arweaveId(source);
  if (id) return fromArweave(id, width ?? PICTURE_WIDTHS[0], fetchImpl);
  const file = await download(imageUrl(source, width), { fetchImpl, maxBytes: MAX_BYTES, timeoutMs: 10_000 });
  return file && TYPES.includes(file.type) ? file : null;
}

/** An image block for Claude, or null when the picture cannot be used. */
export async function loadImage(source, { get = fetchPicture, ...options } = {}) {
  const picture = await get(source, options);
  return picture && { type: 'image', source: { type: 'base64', media_type: picture.type, data: Buffer.from(picture.data).toString('base64') } };
}

/** The same, remembering the pictures that are slow to get. */
export function createPictures({ db, fetchImpl, now = Date.now }) {
  const working = new Map();
  return async function get(source, { width = PICTURE_WIDTHS[0] } = {}) {
    const id = arweaveId(source);
    if (!id) return fetchPicture(source, { width, fetchImpl });
    const key = `${id}/${width}`;
    const saved = db.get('SELECT webp FROM pictures WHERE key = ?', key);
    if (saved) return { type: 'image/webp', data: Buffer.from(saved.webp) };
    if (!working.has(key)) {
      working.set(key, fromArweave(id, width, fetchImpl ?? fetch)
        .then((picture) => {
          if (picture) {
            db.run('DELETE FROM pictures WHERE created_at < ?', now() - KEEP_MS);
            db.run('INSERT OR REPLACE INTO pictures VALUES (?, ?, ?)', key, picture.data, now());
          }
          return picture;
        })
        .finally(() => working.delete(key)));
    }
    return working.get(key);
  };
}
