// How the view writes numbers and titles in its texts: a count (atoms, residues, triangles, a chip's) is written in
// plain digits, with no thousands separator and in any locale ('494769 atoms', 'protein 13284'). The quick chips, the
// objects list, the `objects` answer, the selection's result line and the status lines all write their counts through
// formatCount; where there is little room, the target's strip and an object's row, through shortCount. A title
// given all in capitals (a PDB's TITLE) is written in sentence case by sentenceCase. No DOM.

/** A count as the view writes it: plain digits, no separator, whatever the browser's locale ('34240', '1234567'). */
export function formatCount(count: number): string {
  return Math.round(count).toFixed(0);
}

/** From how many on a count is written in thousands where there is little room. */
const THOUSANDS = 10000;

/** A count where there is little room for it: whole under 10000, in thousands from there ('9999', '10k', '495k'); every
 * figure is in the tooltip beside it. */
export function shortCount(count: number): string {
  return count < THOUSANDS ? formatCount(count) : `${formatCount(count / 1000)}k`;
}

/**
 * A title in sentence case when it is all in capitals: its first letter capital and nothing else ('THE GEOMETRY OF
 * TRYPSIN' → 'The geometry of trypsin'); a title with any small letter, or none at all, is left as it is.
 */
export function sentenceCase(title: string): string {
  if (title === title.toLowerCase() || title !== title.toUpperCase()) return title;
  return title.toLowerCase().replace(/\p{Ll}/u, (letter) => letter.toUpperCase());
}
