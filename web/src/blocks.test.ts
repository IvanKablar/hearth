import { describe, expect, it } from 'vitest';
import type { Block } from './api.ts';
import { barOf, blockTime, heatOf, mergeBlocks } from './blocks.ts';

const block = (number: number, timestamp = number * 2, hash = `0x${number}`): Block => ({
  number: String(number), hash, parentHash: '0x', timestamp, transactionCount: 0
});
const numbers = (blocks: Block[]) => blocks.map((b) => b.number);

describe('mergeBlocks', () => {
  it('sorts by number, keeps each block once and only the newest', () => {
    expect(numbers(mergeBlocks([block(10), block(9)], [block(10), block(11)], 3))).toEqual(['11', '10', '9']);
    expect(numbers(mergeBlocks([block(10), block(9)], [block(11)], 2))).toEqual(['11', '10']);
  });

  it('takes the added block where a number was forged anew', () => {
    expect(mergeBlocks([block(5)], [block(5, 10, '0xnew')], 5)[0]!.hash).toBe('0xnew');
  });
});

describe('heatOf', () => {
  it('cools down from the newest block on', () => {
    expect([0, 1, 2, 3, 7, 15, 31, 59].map(heatOf)).toEqual([0, 1, 1, 2, 3, 4, 5, 5]);
  });
});

describe('barOf', () => {
  it('shows empty blocks flat and small ones beside large ones', () => {
    expect(barOf(0, 100)).toBe(0);
    expect(barOf(1, 100)).toBeCloseTo(0.1);
    expect(barOf(100, 100)).toBe(1);
  });
});

describe('blockTime', () => {
  it('averages steady blocks', () => {
    expect(blockTime([block(3), block(2), block(1)])).toBe(2);
  });

  it('says nothing about one block or a moved clock', () => {
    expect(blockTime([block(1)])).toBeNull();
    expect(blockTime([block(3, 1000), block(2, 3000), block(1, 2998)])).toBeNull();
    const steady = Array.from({ length: 30 }, (_, i) => block(30 - i));
    expect(blockTime([block(31, 86_400 * 30), ...steady])).toBeNull();
  });
});
