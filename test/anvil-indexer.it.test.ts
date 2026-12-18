import { spawn, type ChildProcess } from 'node:child_process';
import { createServer } from 'node:net';
import { afterEach, describe, expect, it } from 'vitest';
import type { ChainEvent } from '../src/core/index.ts';
import { Indexer } from '../src/indexer/indexer.ts';
import { MemoryStorage } from '../src/storage/memory/memory-storage.ts';
import { AnvilAdapter } from '../src/families/evm/adapters/anvil/anvil-adapter.ts';

// Runs against a real `anvil` binary on a free port of its own; never touches another node.

function freePort(): Promise<number> {
  return new Promise((resolve) => {
    const server = createServer();
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address() as { port: number };
      server.close(() => resolve(port));
    });
  });
}

async function startAnvil(port: number): Promise<ChildProcess> {
  const anvil = spawn('anvil', ['--host', '127.0.0.1', '--port', String(port), '--silent'], { stdio: 'ignore' });
  for (let i = 0; i < 50; i++) {
    try {
      await rpc(port, 'eth_blockNumber');
      return anvil;
    } catch {
      await new Promise((r) => setTimeout(r, 100));
    }
  }
  throw new Error('anvil did not start');
}

async function rpc(port: number, method: string, params: unknown[] = []): Promise<unknown> {
  const response = await fetch(`http://127.0.0.1:${port}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params })
  });
  return ((await response.json()) as { result: unknown }).result;
}

async function stopAnvil(anvil: ChildProcess): Promise<void> {
  if (anvil.exitCode !== null) return;
  await new Promise((resolve) => {
    anvil.once('exit', resolve);
    anvil.kill();
  });
}

describe('Anvil (integration)', () => {
  let anvil: ChildProcess | null = null;

  afterEach(async () => {
    if (anvil) await stopAnvil(anvil);
    anvil = null;
  });

  it('indexes mined blocks and starts again after Anvil restarts', async () => {
    const port = await freePort();
    anvil = await startAnvil(port);
    await rpc(port, 'anvil_mine', ['0x4']);

    const storage = new MemoryStorage();
    const events: ChainEvent[] = [];
    const indexer = new Indexer(new AnvilAdapter('test', `http://127.0.0.1:${port}`), storage, (e) => events.push(e));

    await indexer.tick();
    expect((await storage.cursor('test'))?.number).toBe(4n);

    // A restarted Anvil has a new genesis and fewer blocks.
    await stopAnvil(anvil);
    anvil = await startAnvil(port);
    await rpc(port, 'anvil_mine', ['0x1']);
    await indexer.tick();

    expect(events.map((e) => e.type)).toEqual(['blocks', 'reset', 'blocks']);
    expect((await storage.cursor('test'))?.number).toBe(1n);
  }, 20000);

  it('stores transfers, contract creations and their logs, and reads accounts live', async () => {
    const port = await freePort();
    anvil = await startAnvil(port);
    const [sender, receiver] = (await rpc(port, 'eth_accounts')) as string[];
    // Init code that emits one log with topic 0x2a and deploys no code: PUSH1 2a PUSH1 0 PUSH1 0 LOG1 STOP.
    const transfer = (await rpc(port, 'eth_sendTransaction', [{ from: sender, to: receiver, value: '0x1' }])) as string;
    const creation = (await rpc(port, 'eth_sendTransaction', [{ from: sender, data: '0x602a60006000a100' }])) as string;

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
