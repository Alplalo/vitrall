// The colours of each object's pane of glass in the left panel (ui/objects_list.ts): those its atoms have in the buffer
// drawn, never others. Pure: no DOM and no GPU here.

/** At most how many colours a pane has, and the least part of the object's atoms that one of them is of. */
const MOST = 3, LEAST = 0.04;
/** In more colours than MANY (a rainbow), as many as TAKEN are taken along the object's atoms instead. */
const MANY = 12, TAKEN = 5;
/** Carbon's atomic number: it takes a scheme's colours, where the other elements keep their own. */
const CARBON = 6;

/** A packed colour (r, g and b from the low byte up; what the high one holds is no colour) as the page writes it. */
const written = (c: number): string => `rgb(${c & 255}, ${(c >> 8) & 255}, ${(c >> 16) & 255})`;

/**
 * The colours of each of `count` objects: `colors` per atom as the buffer has them (packed), `owners` per atom the object
 * it is of, `elements` per atom its atomic number. Up to MOST, the commonest first, each of LEAST of the object's atoms at
 * least; of an object in more than MANY, TAKEN of them at even steps along its atoms (its carbons, when it has any). None
 * for an object of no atoms, nor for any when the buffer is not of these atoms.
 */
export function glassColours(colors: ArrayLike<number>, owners: ArrayLike<number>, elements: ArrayLike<number>,
  count: number): string[][] {
  const tallies = Array.from({ length: count }, () => new Map<number, number>());
  if (colors.length !== owners.length) return tallies.map(() => []);
  for (let i = 0; i < colors.length;) {
    // A run of atoms of one colour and object is counted at once.
    const c = colors[i] & 0xffffff, owner = owners[i], from = i;
    do i++; while (i < colors.length && owners[i] === owner && (colors[i] & 0xffffff) === c);
    const tally = tallies[owner];
    tally?.set(c, (tally.get(c) ?? 0) + i - from);
  }
  return tallies.map((tally, k) => {
    if (tally.size > MANY) return along(colors, owners, elements, k);
    const atoms = [...tally.values()].reduce((sum, n) => sum + n, 0);
    return [...tally].filter(([, n]) => n >= LEAST * atoms).sort(([, a], [, b]) => b - a).slice(0, MOST)
      .map(([c]) => written(c));
  });
}

/** TAKEN colours at even steps along the atoms of object k: along its carbons, when it has any. */
function along(colors: ArrayLike<number>, owners: ArrayLike<number>, elements: ArrayLike<number>, k: number): string[] {
  const own: number[] = [], carbons: number[] = [];
  for (let i = 0; i < colors.length; i++) {
    if (owners[i] !== k) continue;
    own.push(i);
    if (elements[i] === CARBON) carbons.push(i);
  }
  const atoms = carbons.length > 0 ? carbons : own;
  return Array.from({ length: TAKEN }, (_, j) => written(colors[atoms[Math.floor(((j + 0.5) * atoms.length) / TAKEN)]]));
}
