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

/** A maximum that may be missing: null means no maximum. */
export const maxToHbar = (tinybar) => (tinybar === null || tinybar === undefined ? null : tinybarToHbar(tinybar));
/** Whether a price is above a maximum that may be missing. */
export const overMax = (priceTinybar, maxTinybar) => maxTinybar !== null && maxTinybar !== undefined && priceTinybar > maxTinybar;
