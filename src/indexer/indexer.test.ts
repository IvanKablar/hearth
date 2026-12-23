import { describe, expect, it, vi } from 'vitest';
import type {
  BlockData,
  BlockHeader,
  CallResult,
  ChainAdapter,
  ChainEvent,
  EvmAccount,
  EvmCallFrame,
  EvmLog,
  EvmTokenInfo,
  EvmTransaction
} from '../core/index.ts';
import { MemoryStorage } from '../storage/memory/memory-storage.ts';
import { BATCH_SIZE, hasDiverged, Indexer, startOf, type IndexerOptions } from './indexer.ts';

/** A chain in memory: `mine` adds blocks, `restart` begins a new chain with other hashes. */
class FakeChain implements ChainAdapter {
  readonly chain = { id: 'fake', family: 'evm' as const, name: 'Fake' };
  readonly capabilities = { devControls: true, traces: false, blockTraces: false, opcodeTraces: false, chainEvents: false, finality: [], reorgs: false, resets: true };
  private blocks: BlockData[] = [];
  private run = 0;
  /** How long reading a block takes. */
  delayMs = 0;

  constructor(blocks: number) {
    this.mine(blocks);
  }

  /** Adds empty blocks, or one block with a transfer from 0xa to 0xb and one log when `withTransfer` is set. */
  mine(count: number, withTransfer = false): void {
    for (let i = 0; i < count; i++) {
      const number = BigInt(this.blocks.length);
      const hash = `0x${this.run}-${number}`;
      const transactions: EvmTransaction[] = withTransfer
        ? [{
            chainId: 'fake', hash: `0xt${hash}`, blockNumber: number, index: 0, from: '0xa', to: '0xb',
            createdContract: null, value: 5n, nonce: 0, input: '0x', status: 'success', gasUsed: 21000n, gasPrice: 1n
          }]
        : [];
      const logs: EvmLog[] = withTransfer
        ? [{ chainId: 'fake', blockNumber: number, index: 0, transactionHash: `0xt${hash}`, address: '0xb', topics: ['0x1'], data: '0x' }]
        : [];
      this.blocks.push({
        family: 'evm',
        header: {
          chainId: 'fake',
          number,
          hash,
          parentHash: number === 0n ? '0x0' : `0x${this.run}-${number - 1n}`,
          timestamp: 1700000000 + Number(number),
          transactionCount: transactions.length
        },
        transactions,
        logs,
        tokenTransfers: [],
        contractCreations: []
      });
    }
  }

  restart(blocks: number): void {
    this.run++;
    this.blocks = [];
    this.mine(blocks);
  }

  async headNumber(): Promise<bigint> {
    return BigInt(this.blocks.length - 1);
  }

  async block(number: bigint): Promise<BlockHeader | null> {
    return this.blocks[Number(number)]?.header ?? null;
  }

  async blockData(number: bigint): Promise<BlockData | null> {
    if (this.delayMs > 0) await new Promise((resolve) => setTimeout(resolve, this.delayMs));
    return this.blocks[Number(number)] ?? null;
  }

  async account(address: string): Promise<EvmAccount> {
    return { address, balance: 0n, nonce: 0, isContract: false };
  }

  async code(): Promise<string> {
    return '0x';
  }

  async tokenInfo(address: string): Promise<EvmTokenInfo> {
    return { address, name: null, symbol: null, decimals: null };
  }

  async trace(): Promise<EvmCallFrame | null> {
    return null;
  }

  async call(): Promise<CallResult> {
    return { success: true, output: '0x', error: null };
  }

  async traceCall(): Promise<EvmCallFrame> {
    throw new Error('not used here');
  }

  async callsAtOtherTimes(): Promise<boolean> {
    return false;
  }

  async storageAt(): Promise<string> {
    return `0x${'0'.repeat(64)}`;
  }

  async steps(): Promise<null> {
    return null;
  }

  async stepsOfCall(): Promise<never[]> {
    return [];
  }
}

function setup(blocks: number, options?: IndexerOptions) {
  const chain = new FakeChain(blocks);
  const storage = new MemoryStorage();
  const events: ChainEvent[] = [];
  const indexer = new Indexer(chain, storage, (event) => events.push(event), options);
  return { chain, storage, events, indexer };
}

describe('hasDiverged', () => {
  const cursor = { number: 5n, hash: '0xa' };
  const blockWith = (hash: string): BlockHeader =>
    ({ chainId: 'c', number: 5n, hash, parentHash: '0x', timestamp: 0, transactionCount: 0 });

  it('is false while the chain still has the cursor block', () => {
    expect(hasDiverged(cursor, 7n, blockWith('0xa'))).toBe(false);
  });

  it('is true when the chain is shorter than the cursor', () => {
    expect(hasDiverged(cursor, 3n, null)).toBe(true);
  });

  it('is true when another block sits at the cursor height', () => {
    expect(hasDiverged(cursor, 7n, blockWith('0xb'))).toBe(true);
  });
});

describe('Indexer', () => {
  it('reads the chain from genesis and reports the new blocks', async () => {
    const { storage, events, indexer } = setup(3);

    await indexer.tick();

    expect(await storage.cursor('fake')).toEqual({ number: 2n, hash: '0x0-2' });
    expect(events).toEqual([{ type: 'blocks', chainId: 'fake', blocks: expect.any(Array) }]);
  });

  it('stores the transactions and logs of the blocks it reads', async () => {
    const { chain, storage, indexer } = setup(1);
    chain.mine(1, true);

    await indexer.tick();

    const [transfer] = await storage.addressTransactions('fake', '0xb', 10);
    expect(transfer).toMatchObject({ from: '0xa', to: '0xb', value: 5n, blockNumber: 1n });
    expect(await storage.transactionLogs('fake', transfer!.hash)).toHaveLength(1);
  });

  it('reads one batch per tick and tells whether more blocks are waiting', async () => {
    const { storage, indexer } = setup(BATCH_SIZE + 20);

    expect(await indexer.tick()).toBe(true);
    expect((await storage.cursor('fake'))?.number).toBe(BigInt(BATCH_SIZE - 1));
    expect(await indexer.tick()).toBe(false);
    expect((await storage.cursor('fake'))?.number).toBe(BigInt(BATCH_SIZE + 19));
    expect(await indexer.tick()).toBe(false);
  });

  it('reports nothing when no block is new', async () => {
    const { events, indexer } = setup(3);
    await indexer.tick();

    await indexer.tick();

    expect(events).toHaveLength(1);
  });

  it('starts again from genesis when the chain was restarted', async () => {
    const { chain, storage, events, indexer } = setup(5);
    await indexer.tick();

    chain.restart(2);
    await indexer.tick();

    expect(events.map((e) => e.type)).toEqual(['blocks', 'reset', 'blocks']);
    expect(await storage.cursor('fake')).toEqual({ number: 1n, hash: '0x1-1' });
    expect((await storage.latestBlocks('fake', 10)).map((b) => b.hash)).toEqual(['0x1-1', '0x1-0']);
  });

  it('finds the first block by number or counted back from the head', () => {
    expect(startOf(0n, 50n)).toBe(0n);
    expect(startOf(20n, 50n)).toBe(20n);
    expect(startOf(80n, 50n)).toBe(0n);
    expect(startOf(-10n, 50n)).toBe(40n);
    expect(startOf(-100n, 50n)).toBe(0n);
  });

  it('starts at the first block on a chain that has it, and reads a shorter chain from genesis', async () => {
    const { chain, storage, indexer } = setup(10, { firstBlock: 6n });

    await indexer.tick();
    expect((await storage.latestBlocks('fake', 20)).map((b) => b.number)).toEqual([9n, 8n, 7n, 6n]);

    chain.restart(2);
    await indexer.tick();
    expect((await storage.latestBlocks('fake', 20)).map((b) => b.number)).toEqual([1n, 0n]);
  });
});

describe('Indexer.start', () => {
  it('catches up without a pause and only then waits for the interval', async () => {
    vi.useFakeTimers();
    const { storage, chain, indexer } = setup(3 * BATCH_SIZE);

    indexer.start(1000);
    await vi.advanceTimersByTimeAsync(10);
    expect((await storage.cursor('fake'))?.number).toBe(BigInt(3 * BATCH_SIZE - 1));

    chain.mine(1);
    await vi.advanceTimersByTimeAsync(500);
    expect((await storage.cursor('fake'))?.number).toBe(BigInt(3 * BATCH_SIZE - 1));
    await vi.advanceTimersByTimeAsync(600);
    expect((await storage.cursor('fake'))?.number).toBe(BigInt(3 * BATCH_SIZE));
    indexer.stop();
    vi.useRealTimers();
  });

  it('keeps the node busy only for its share of the time while catching up', async () => {
    vi.useFakeTimers();
    const { chain, storage, indexer } = setup(3 * BATCH_SIZE, { catchUpShare: 25 });
    chain.delayMs = 100;

    // Each batch takes 100 ms; a quarter of the time means 300 ms of pause after it.
    indexer.start(1000);
    await vi.advanceTimersByTimeAsync(110);
    expect((await storage.cursor('fake'))?.number).toBe(BigInt(BATCH_SIZE - 1));
    await vi.advanceTimersByTimeAsync(350);
    expect((await storage.cursor('fake'))?.number).toBe(BigInt(BATCH_SIZE - 1));
    await vi.advanceTimersByTimeAsync(60);
    expect((await storage.cursor('fake'))?.number).toBe(BigInt(2 * BATCH_SIZE - 1));
    indexer.stop();
    vi.useRealTimers();
  });

  it('logs an unreachable chain once and again when it is back, not on every retry', async () => {
    vi.useFakeTimers();
    const errors = vi.spyOn(console, 'error').mockImplementation(() => {});
    const logs = vi.spyOn(console, 'log').mockImplementation(() => {});
    const { chain, indexer } = setup(3);
    let down = true;
    const head = chain.headNumber.bind(chain);
    chain.headNumber = () => (down ? Promise.reject(new Error('HTTP request failed')) : head());

    indexer.start(1000);
    await vi.advanceTimersByTimeAsync(120000);
    down = false;
    await vi.advanceTimersByTimeAsync(31000);
    indexer.stop();

    expect(errors).toHaveBeenCalledTimes(1);
    expect(logs).toHaveBeenCalledWith('Indexer fake: reachable again');
    errors.mockRestore();
    logs.mockRestore();
    vi.useRealTimers();
  });
});
