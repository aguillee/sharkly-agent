// Collections repeat traits with different spelling: "ROPA" and "Ropa" can be two
// groups, and "camiseta_santuario" is shown to people as "Camiseta santuario".
// People mean the same thing, so we compare them the way a person would.

/** Ignores case, accents and the spaces, hyphens or underscores between words. */
export const traitKey = (text) =>
  String(text)
    .normalize('NFD')
    .replace(/\p{M}/gu, '')
    .toLowerCase()
    .trim()
    .replace(/(?<=\S)[\s_-]+(?=\S)/g, '');

export const sameTrait = (a, b) => traitKey(a) === traitKey(b);

/** Every entry of the collection for that trait, with its exact spelling. */
export function findTraits(traits, type, value) {
  return traits
    .filter((group) => sameTrait(group.type, type))
    .flatMap((group) => group.values.filter((v) => sameTrait(v.value, value)).map((v) => ({ ...v, type: group.type })));
}

const pairs = (text) => {
  const key = traitKey(text).replace(/\s/g, '');
  return new Set(Array.from({ length: Math.max(1, key.length - 1) }, (_, i) => key.slice(i, i + 2)));
};

/** From 0 to 1, how alike two names are, so a typo still finds its collection. */
export function likeness(a, b) {
  const [x, y] = [pairs(a), pairs(b)];
  let shared = 0;
  for (const p of x) if (y.has(p)) shared++;
  return (2 * shared) / (x.size + y.size);
}

/** Traits to offer when there is no match: same value elsewhere, or a similar word. */
export function similarTraits(traits, type, value, max = 12) {
  const words = String(value).split(/[\s_-]+/).map(traitKey).filter((w) => w.length > 2);
  const scored = traits.flatMap((group) =>
    group.values.map((v) => {
      const key = traitKey(v.value);
      const hits = words.filter((w) => key.includes(w)).length;
      return { type: group.type, value: v.value, score: hits * 2 + (hits && sameTrait(group.type, type) ? 1 : 0) };
    }),
  );
  return scored.filter((t) => t.score).sort((a, b) => b.score - a.score).slice(0, max).map(({ type: t, value: v }) => ({ type: t, value: v }));
}
