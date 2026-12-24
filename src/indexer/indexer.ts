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

export interface IndexerOptions {
  /**
   * Where to start on a chain not read yet, so a long-running chain need not be read from its first block. A block number
   * counts when the chain has that block; a shorter chain, e.g. one that started again, is read from block 0. A negative
   * number counts back from the head: -1000 reads the last thousand blocks.
   */
  readonly firstBlock?: bigint;
  /**
   * The share of time, in percent, catching up may keep the node busy: after a batch that took t, Hearth waits
   * t × (100 − share) / share. A busy or slow node thus gets longer pauses by itself. 100, no pause, by default.
   */
  readonly catchUpShare?: number;
}

/** The first block to read on a chain not read yet; see `IndexerOptions.firstBlock`. */
export function startOf(firstBlock: bigint, head: bigint): bigint {
  if (firstBlock < 0n) return head + firstBlock > 0n ? head + firstBlock : 0n;
  return head >= firstBlock ? firstBlock : 0n;
}

/** Reads one chain into the storage, block by block, and reports what it stored. */
export class Indexer {
  private readonly adapter: ChainAdapter;
  private readonly storage: Storage;
  private readonly onEvent: (event: ChainEvent) => void;
  private readonly firstBlock: bigint;
  private readonly catchUpShare: number;
  private timer: ReturnType<typeof setTimeout> | null = null;

  constructor(adapter: ChainAdapter, storage: Storage, onEvent: (event: ChainEvent) => void, { firstBlock = 0n, catchUpShare = 100 }: IndexerOptions = {}) {
    if (!(catchUpShare > 0 && catchUpShare <= 100)) throw new Error(`The catch-up share is a percentage above 0, not ${catchUpShare}`);
    this.adapter = adapter;
    this.storage = storage;
    this.onEvent = onEvent;
    this.firstBlock = firstBlock;
    this.catchUpShare = catchUpShare;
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

    const from = cursor ? cursor.number + 1n : startOf(this.firstBlock, head);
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
    if (cursor && blocks[0].header.parentHash !== cursor.hash) return false;

    await this.storage.saveBlocks(chainId, blocks);
    this.onEvent({ type: 'blocks', chainId, blocks: blocks.map((block) => block.header) });
    return blocks.at(-1)!.header.number < head;
  }

  /**
   * Ticks every `intervalMs` until stopped; while it catches up, at once or after a pause that keeps to `catchUpShare`.
   * While ticks fail (e.g. the node is down) it waits twice as long
   * each time, up to `MAX_RETRY_MS`, and logs only when the failure starts and when the chain is back,
   * so an unreachable node does not flood the log.
   */
  start(intervalMs = 1000): void {
    const chainId = this.adapter.chain.id;
    let delay = intervalMs;
    let failing = false;
    const loop = async () => {
      let behind = false;
      const started = Date.now();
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
      const pause = ((Date.now() - started) * (100 - this.catchUpShare)) / this.catchUpShare;
      if (this.timer !== null) this.timer = setTimeout(() => void loop(), behind ? pause : delay);
    };
    this.timer = setTimeout(() => void loop(), 0);
  }

  stop(): void {
    if (this.timer !== null) clearTimeout(this.timer);
    this.timer = null;
  }
}
