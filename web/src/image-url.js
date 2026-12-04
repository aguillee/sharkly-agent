const decode = (part) => {
  try {
    return decodeURIComponent(part);
  } catch {
    return part;
  }
};

/** IPFS images go through the SentX image network, which already has them and resizes them. */
export function imageUrl(url, width = 400) {
  if (!url) return null;
  if (url.startsWith('ipfs://')) {
    // Some paths come already encoded and some do not.
    const path = url.slice(7).split('/').map((part) => encodeURIComponent(decode(part))).join('/');
    return `https://sentx.b-cdn.net/${path}?optimizer=image&width=${width}`;
  }
  if (url.startsWith('ar://')) return `https://arweave.net/${url.slice(5)}`;
  if (!url.startsWith('https://')) return null;
  const { hostname, origin, pathname } = new URL(url);
  return hostname.endsWith('sentx.b-cdn.net') || hostname.startsWith('sentx-') ? `${origin}${pathname}?optimizer=image&width=${width}` : url;
}
