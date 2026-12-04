const decode = (part) => {
  try {
    return decodeURIComponent(part);
  } catch {
    return part;
  }
};

export const PICTURE_WIDTHS = [480, 960];

/** The id of a file kept on Arweave, or null. */
export const arweaveId = (url) => /^(?:ar:\/\/|https:\/\/arweave\.net\/)([\w-]{43})$/.exec(url ?? '')?.[1] ?? null;

/** IPFS images go through the SentX image network, which already has them and resizes them. */
export function imageUrl(url, width = 400) {
  if (!url) return null;
  if (url.startsWith('ipfs://')) {
    // Some paths come already encoded and some do not.
    const path = url.slice(7).split('/').map((part) => encodeURIComponent(decode(part))).join('/');
    return `https://sentx.b-cdn.net/${path}?optimizer=image&width=${width}`;
  }
  // Arweave only has the originals, of several MB, so Sharkly makes them smaller.
  const id = arweaveId(url);
  if (id) return `/api/picture/${id}?width=${PICTURE_WIDTHS.find((w) => w >= width) ?? PICTURE_WIDTHS.at(-1)}`;
  if (!url.startsWith('https://')) return null;
  const { hostname, origin, pathname } = new URL(url);
  return hostname.endsWith('sentx.b-cdn.net') || hostname.startsWith('sentx-') ? `${origin}${pathname}?optimizer=image&width=${width}` : url;
}
