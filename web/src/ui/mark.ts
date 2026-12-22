/**
 * The mark of an address, like the one a smith strikes into the work: a grid of three by three
 * cells, mirrored left to right, and a hue. Both come from the address, so equal addresses look equal
 * and different ones can be told apart without reading hex. It is an aid, not a proof.
 */
export interface Mark {
  /** Nine cells, row by row; filled or empty. */
  readonly cells: readonly boolean[];
  /** 0 to 359. */
  readonly hue: number;
}

export function markOf(address: string): Mark {
  // All of the address counts: addresses made by hand often differ in a few places only.
  let hash = 2166136261;
  for (const char of address.toLowerCase()) hash = Math.imul(hash ^ char.charCodeAt(0), 16777619) >>> 0;
  hash = Math.imul(hash ^ (hash >>> 15), 2246822519) >>> 0;
  hash = (hash ^ (hash >>> 13)) >>> 0;
  // Two columns of three cells; the third column repeats the first. Never empty and never full.
  const half = (hash % 62) + 1;
  const filled = (row: number, column: number) => ((half >> (row * 2 + (column === 1 ? 1 : 0))) & 1) === 1;
  return {
    cells: [0, 1, 2].flatMap((row) => [0, 1, 2].map((column) => filled(row, column))),
    hue: ((hash >>> 8) % 24) * 15
  };
}
