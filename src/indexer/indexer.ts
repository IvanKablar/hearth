import type { BlockData, BlockHeader, ChainAdapter, ChainCursor, ChainEvent, Storage } from '../core/index.ts';

/** Blocks read and stored per tick at most. */
export const BATCH_SIZE = 500;

/** Longest wait between two attempts while the chain cannot be read. */
const MAX_RETRY_MS = 30000;

/**
 * Whether the chain no longer contains the stored cursor block: it is shorter
 * than the cursor or has another block at that height. On a local dev chain this
 * means it was restarted; on other chains it would be a reorg.
 */
export function hasDiverged(cursor: ChainCursor, head: bigint, blockAtCursor: BlockHeader | null): boolean {
  return head < cursor.number || blockAtCursor?.hash !== cursor.hash;
}

/** Reads one chain into the storage, block by block, and reports what it stored. */
export class Indexer {
  private readonly adapter: ChainAdapter;
  private readonly storage: Storage;
  private readonly onEvent: (event: ChainEvent) => void;
  private timer: ReturnType<typeof setTimeout> | null = null;

  constructor(adapter: ChainAdapter, storage: Storage, onEvent: (event: ChainEvent) => void) {
    this.adapter = adapter;
    this.storage = storage;
    this.onEvent = onEvent;
  }

  /** Reads what is new on the chain since the last tick. True when more blocks are already waiting. */
  async tick(): Promise<boolean> {
    const chainId = this.adapter.chain.id;
    const head = await this.adapter.headNumber();
    let cursor = await this.storage.cursor(chainId);

    if (cursor && hasDiverged(cursor, head, await this.adapter.block(cursor.number))) {
      if (!this.adapter.capabilities.resets) {
        throw new Error(`Chain ${chainId} diverged at block ${cursor.number}; reorgs are not handled yet`);
      }
      await this.storage.clearChain(chainId);
      this.onEvent({ type: 'reset', chainId });
      cursor = null;
    }

    const from = cursor ? cursor.number + 1n : 0n;
    if (from > head) return false;
    const to = head - from >= BigInt(BATCH_SIZE) ? from + BigInt(BATCH_SIZE) - 1n : head;

    // All blocks of the range at once; the adapter sends the calls together.
    const numbers: bigint[] = [];
    for (let number = from; number <= to; number++) numbers.push(number);
    const fetched = await Promise.all(numbers.map((number) => this.adapter.blockData(number)));

    const blocks: BlockData[] = [];
    for (const block of fetched) {
      if (!block) break;
      blocks.push(block);
    }
    if (blocks.length === 0) return false;
    // The chain changed between the check above and reading the range: the next tick sorts it out.
    if (cursor && blocks[0]!.header.parentHash !== cursor.hash) return false;

    await this.storage.saveBlocks(chainId, blocks);
    this.onEvent({ type: 'blocks', chainId, blocks: blocks.map((block) => block.header) });
    return blocks.at(-1)!.header.number < head;
  }

  /**
   * Ticks every `intervalMs` until stopped, without a pause while it catches up. While ticks fail (e.g. the node is down) it waits twice as long
   * each time, up to `MAX_RETRY_MS`, and logs only when the failure starts and when the chain is back,
   * so an unreachable node does not flood the log.
   */
  start(intervalMs = 1000): void {
    const chainId = this.adapter.chain.id;
    let delay = intervalMs;
    let failing = false;
    const loop = async () => {
      let behind = false;
      try {
        behind = await this.tick();
        if (failing) console.log(`Indexer ${chainId}: reachable again`);
        failing = false;
        delay = intervalMs;
      } catch (error) {
        if (!failing) {
          const message = error instanceof Error ? error.message : String(error);
          console.error(`Indexer ${chainId}: ${message}; retrying quietly every ${MAX_RETRY_MS / 1000} s at most`);
        }
        failing = true;
        delay = Math.min(delay * 2, MAX_RETRY_MS);
      }
      if (this.timer !== null) this.timer = setTimeout(loop, behind ? 0 : delay);
    };
    this.timer = setTimeout(loop, 0);
  }

  stop(): void {
    if (this.timer !== null) clearTimeout(this.timer);
    this.timer = null;
  }
}
