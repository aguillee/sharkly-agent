// Pictures of NFTs for the model to look at. The addresses come from third
// parties, so only known image hosts are ever contacted.

import { imageUrl } from '../web/src/image-url.js';

const HOSTS = /^(?:sentx|sentx-blob|sentx-nftstorage|hashinals-sentx)\.b-cdn\.net$|^blob\.sentx\.io$|(?:^|\.)arweave\.net$/;
const TYPES = ['image/jpeg', 'image/png', 'image/webp', 'image/gif'];
const MAX_BYTES = 3_000_000;

/** An image block for Claude, or null when the picture cannot be used. */
export async function loadImage(source, { fetchImpl = fetch } = {}) {
  let url = imageUrl(source);
  try {
    for (let hop = 0; url && hop < 4; hop++) {
      const { protocol, hostname } = new URL(url);
      if (protocol !== 'https:' || !HOSTS.test(hostname)) return null;
      const res = await fetchImpl(url, { redirect: 'manual', signal: AbortSignal.timeout(10_000) });
      if (res.status >= 300 && res.status < 400) {
        url = new URL(res.headers.get('location'), url).href;
        continue;
      }
      const type = res.headers.get('content-type')?.split(';')[0];
      if (!res.ok || !TYPES.includes(type) || Number(res.headers.get('content-length') ?? 0) > MAX_BYTES) {
        await res.body?.cancel();
        return null;
      }
      const chunks = [];
      let size = 0;
      for await (const chunk of res.body) {
        size += chunk.length;
        if (size > MAX_BYTES) return null;
        chunks.push(chunk);
      }
      return { type: 'image', source: { type: 'base64', media_type: type, data: Buffer.concat(chunks).toString('base64') } };
    }
  } catch {
    // A picture is a help, never a requirement.
  }
  return null;
}
