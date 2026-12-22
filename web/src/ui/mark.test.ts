import { describe, expect, it } from 'vitest';
import { markOf } from './mark.ts';

const address = (n: number) => `0x${n.toString(16).padStart(40, '0')}`;

describe('markOf', () => {
  it('gives the same address the same mark, however it is written', () => {
    expect(markOf(`0x${'aB'.repeat(20)}`)).toEqual(markOf(`0x${'ab'.repeat(20)}`));
  });

  it('is mirrored, never empty and never full', () => {
    for (let n = 0; n < 500; n++) {
      const { cells } = markOf(address(n));
      expect(cells).toHaveLength(9);
      expect(new Set(cells).size).toBe(2);
      for (const row of [0, 3, 6]) expect(cells[row]).toBe(cells[row + 2]);
    }
  });

  it('spreads neighbouring addresses over many marks', () => {
    const marks = new Set(Array.from({ length: 200 }, (_, n) => JSON.stringify(markOf(address(n)))));
    expect(marks.size).toBeGreaterThan(170);
  });
});
