import type { Block } from './api.ts';

/** Known and added blocks together, newest first, each once. */
export function mergeBlocks(known: readonly Block[], added: readonly Block[], limit: number): Block[] {
  const byNumber = new Map([...known, ...added].map((block) => [block.number, block]));
  return [...byNumber.values()].sort((a, b) => (BigInt(a.number) < BigInt(b.number) ? 1 : -1)).slice(0, limit);
}

/** How far a block has cooled down, 0 (just forged) to 5 (cold), by how many newer ones there are. */
export const heatOf = (newer: number): number => [1, 3, 7, 15, 31].filter((limit) => newer >= limit).length;

/** Height of a block's bar from 0 to 1. The root keeps a block with one transaction visible beside one with many. */
export const barOf = (transactions: number, most: number): number => (transactions === 0 ? 0 : Math.sqrt(transactions / Math.max(most, 1)));

/** Seconds between two blocks on average; null when that says nothing (one block, or the clock was moved). */
export function blockTime(blocks: readonly Block[]): number | null {
  const [newest, oldest] = [blocks[0], blocks.at(-1)];
  if (!newest || !oldest || newest === oldest) return null;
  const steps = blocks.slice(1).map((block, i) => blocks[i]!.timestamp - block.timestamp);
  const average = (newest.timestamp - oldest.timestamp) / steps.length;
  return steps.every((step) => step >= 0 && step <= 10 * Math.max(average, 1)) ? average : null;
}
