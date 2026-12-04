import { h } from './dom.js';
import { imageUrl } from './image-url.js';

const broken = new Set();

/** A picture of an NFT. A quiet empty square takes its place when there is none. */
export function picture(source, alt = '', width = 400) {
  const src = imageUrl(source, width);
  const empty = () => h('span', { class: 'picture empty-picture', role: alt ? 'img' : null, 'aria-label': alt || null });
  if (!src || broken.has(src)) return empty();
  return h('img', {
    class: 'picture', src, alt, decoding: 'async', draggable: 'false',
    onError: (e) => {
      // The image network sometimes needs a second try to find a file.
      if (!e.target.dataset.retried) {
        e.target.dataset.retried = '1';
        setTimeout(() => (e.target.src = `${src}${src.includes('?') ? '&' : '?'}retry=1`), 1500);
        return;
      }
      broken.add(src);
      e.target.replaceWith(empty());
    },
  });
}
