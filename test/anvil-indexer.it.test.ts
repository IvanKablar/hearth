import type { ChildProcess } from 'node:child_process';
import { afterEach, describe, expect, it } from 'vitest';
import type { ChainEvent } from '../src/core/index.ts';
import { Indexer } from '../src/indexer/indexer.ts';
import { MemoryStorage } from '../src/storage/memory/memory-storage.ts';
import { AnvilAdapter } from '../src/families/evm/adapters/anvil/anvil-adapter.ts';
import { startAnvil, stopAnvil } from './anvil.ts';

// Runs against a real `anvil` binary on a free port of its own; never touches another node.

async function rpc(port: number, method: string, params: unknown[] = []): Promise<unknown> {
  const response = await fetch(`http://127.0.0.1:${port}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params })
  });
  return ((await response.json()) as { result: unknown }).result;
}

describe('Anvil (integration)', () => {
  let anvil: ChildProcess | null = null;

  afterEach(async () => {
    if (anvil) await stopAnvil(anvil);
    anvil = null;
  });

  it('indexes mined blocks and starts again after Anvil restarts', async () => {
    const started = await startAnvil();
    const { port } = started;
    anvil = started.process;
    await rpc(port, 'anvil_mine', ['0x4']);

    const storage = new MemoryStorage();
    const events: ChainEvent[] = [];
    const indexer = new Indexer(new AnvilAdapter('test', `http://127.0.0.1:${port}`), storage, (e) => events.push(e));

    await indexer.tick();
    expect((await storage.cursor('test'))?.number).toBe(4n);

    // A restarted Anvil has a new genesis and fewer blocks.
    await stopAnvil(anvil);
    // The same port, as a restarted node keeps its address.
    anvil = (await startAnvil(port)).process;
    await rpc(port, 'anvil_mine', ['0x1']);
    await indexer.tick();

    expect(events.map((e) => e.type)).toEqual(['blocks', 'reset', 'blocks']);
    expect((await storage.cursor('test'))?.number).toBe(1n);
  }, 20000);

  it('stores transfers, contract creations and their logs, and reads accounts live', async () => {
    const started = await startAnvil();
    const { port } = started;
    anvil = started.process;
    const [sender, receiver] = (await rpc(port, 'eth_accounts')) as string[];
    // Init code that emits one log with topic 0x2a and deploys no code: PUSH1 2a PUSH1 0 PUSH1 0 LOG1 STOP.
    const transfer = (await rpc(port, 'eth_sendTransaction', [{ from: sender, to: receiver, value: '0x1' }])) as string;
    const creation = (await rpc(port, 'eth_sendTransaction', [{ from: sender, data: '0x602a60006000a100' }])) as string;
    // Under load Anvil may answer with the hash before the block is mined; the tick must find both.
    for (const hash of [transfer, creation]) {
      for (let i = 0; i < 200 && !(await rpc(port, 'eth_getTransactionReceipt', [hash])); i++) await new Promise((resolve) => setTimeout(resolve, 50));
    }

    const adapter = new AnvilAdapter('test', `http://127.0.0.1:${port}`);
    const storage = new MemoryStorage();
    await new Indexer(adapter, storage, () => {}).tick();

    expect(await storage.transaction('test', transfer)).toMatchObject({ from: sender, to: receiver, value: 1n, status: 'success' });
    const created = await storage.transaction('test', creation);
    expect(created).toMatchObject({ to: null, status: 'success' });
    expect(created?.createdContract).toMatch(/^0x[0-9a-f]{40}$/);
    expect(await storage.transactionLogs('test', creation)).toEqual([
      expect.objectContaining({ address: created?.createdContract, topics: [`0x${'0'.repeat(62)}2a`] })
    ]);
    expect(await storage.addressTransactions('test', sender!, 10)).toHaveLength(2);
    expect(await adapter.account(sender!)).toMatchObject({ nonce: 2, isContract: false });
  }, 20000);
});
