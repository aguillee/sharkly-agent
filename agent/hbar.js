// HBAR amounts are handled as integer tinybars. Floats only exist at the edges.

export const TINYBAR = 100_000_000;

export function hbarToTinybar(hbar) {
  const n = Number(hbar);
  if (!Number.isFinite(n) || n < 0) throw new Error(`Invalid HBAR amount: ${hbar}`);
  const tinybar = Math.round(n * TINYBAR);
  if (!Number.isSafeInteger(tinybar)) throw new Error(`HBAR amount too large: ${hbar}`);
  return tinybar;
}

export const tinybarToHbar = (tinybar) => Number(tinybar) / TINYBAR;
