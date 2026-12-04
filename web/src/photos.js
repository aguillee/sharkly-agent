// Photos for the chat. They are made smaller here, before leaving the browser.

const MAX_SIDE = 1280;
const MAX_CHARS = 1_400_000;

/** @returns {{ type: string, data: string }} a JPEG in base64 */
export async function readPhoto(file) {
  let bitmap;
  try {
    bitmap = await createImageBitmap(file);
  } catch {
    throw new Error('That file is not a picture this browser can open. Try a JPG or a PNG.');
  }
  const scale = Math.min(1, MAX_SIDE / Math.max(bitmap.width, bitmap.height));
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.round(bitmap.width * scale));
  canvas.height = Math.max(1, Math.round(bitmap.height * scale));
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = '#fff';
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
  bitmap.close();
  for (const quality of [0.86, 0.7, 0.5]) {
    const data = canvas.toDataURL('image/jpeg', quality).split(',')[1];
    if (data.length <= MAX_CHARS) return { type: 'image/jpeg', data };
  }
  throw new Error('That photo is too large.');
}

export const photoSrc = ({ type, data }) => `data:${type};base64,${data}`;

export const pictureFiles = (transfer) => [...(transfer?.files ?? [])].filter((f) => f.type.startsWith('image/'));
