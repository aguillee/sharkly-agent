import test from 'node:test';
import assert from 'node:assert/strict';
import { imageUrl } from '../src/image-url.js';

test('IPFS paths are encoded once, whether they arrive encoded or not', () => {
  const expected = 'https://sentx.b-cdn.net/cid/Sanctuary%20Dragons%23691.png?optimizer=image&width=400';
  assert.equal(imageUrl('ipfs://cid/Sanctuary%20Dragons%23691.png'), expected);
  assert.equal(imageUrl('ipfs://cid/Sanctuary Dragons#691.png'), expected);
  assert.equal(imageUrl('ipfs://cid/100%.png', 800), 'https://sentx.b-cdn.net/cid/100%25.png?optimizer=image&width=800');
  assert.equal(imageUrl('javascript:alert(1)'), null);
});
