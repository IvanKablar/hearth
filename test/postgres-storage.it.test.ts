import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { BlockData, BlockHeader, TokenStandard } from '../src/core/index.ts';
import { PostgresStorage } from '../src/storage/postgres/postgres-storage.ts';

// Needs the local Postgres (npm run db:up); skipped when HEARTH_TEST_DATABASE_URL is not set.
const url = process.env['HEARTH_TEST_DATABASE_URL'];
const chainId = `it-${Date.now()}`;

const header = (number: bigint): BlockHeader => ({
  chainId,
  number,
  hash: `0x${number}`,
  parentHash: `0x${number - 1n}`,
  timestamp: 1700000000 + Number(number),
  transactionCount: number === 0n ? 0 : 1
});

/** Block `n`; from block 1 on with one transaction from 0xa to 0xb that emitted one log. */
const block = (number: bigint): BlockData => ({
  family: 'evm',
  header: header(number),
  transactions:
    number === 0n
      ? []
      : [{
          chainId, hash: `0xt${number}`, blockNumber: number, index: 0, from: '0xa', to: '0xb', createdContract: null,
          value: 2n ** 200n, nonce: Number(number), input: '0x1234', status: 'reverted', gasUsed: 21000n, gasPrice: 7n
        }],
  logs:
    number === 0n
      ? []
      : [{ chainId, blockNumber: number, index: 0, transactionHash: `0xt${number}`, address: '0xb', topics: ['0x1', '0x2'], data: '0xff' }],
  tokenTransfers: [],
  contractCreations: []
});

describe.skipIf(!url)('PostgresStorage (integration)', () => {
  let storage: PostgresStorage;

  beforeAll(async () => {
    storage = new PostgresStorage(url!);
    await storage.migrate();
  });

  afterAll(async () => {
    await storage.clearChain(chainId);
    await storage.close();
  });

  it('stores blocks, moves the cursor and returns the newest first', async () => {
    await storage.saveBlocks(chainId, [block(0n), block(1n), block(2n)]);

    expect(await storage.cursor(chainId)).toEqual({ number: 2n, hash: '0x2' });
    expect(await storage.latestBlocks(chainId, 2)).toEqual([header(2n), header(1n)]);
  });

  it('returns transactions and logs exactly as stored, even values beyond 64 bits', async () => {
    expect(await storage.transaction(chainId, '0xt1')).toEqual(block(1n).transactions[0]);
    expect(await storage.transactionLogs(chainId, '0xt1')).toEqual(block(1n).logs);
    expect(await storage.blockByHash(chainId, '0x2')).toEqual(header(2n));
  });

  it('pages the transactions of an address from a position', async () => {
    const page = await storage.addressTransactions(chainId, '0xb', 1);
    const next = await storage.addressTransactions(chainId, '0xb', 1, { blockNumber: page[0]!.blockNumber, index: 0 });

    expect(page.map((tx) => tx.hash)).toEqual(['0xt2']);
    expect(next.map((tx) => tx.hash)).toEqual(['0xt1']);
  });

  it('sums the gas per called function of an address', async () => {
    // Blocks 1 and 2 each call 0x1234 on 0xb; both reverted, 21000 gas each.
    expect(await storage.functionGas(chainId, '0xb')).toEqual([
      { selector: '0x', calls: 2, reverted: 2, totalGas: 42000n, maxGas: 21000n }
    ]);
    expect(await storage.functionGas(chainId, '0xa')).toEqual([]);
  });

  it('pages the logs of an address from a position, newest first', async () => {
    const page = await storage.addressLogs(chainId, '0xb', 1);
    const next = await storage.addressLogs(chainId, '0xb', 5, { blockNumber: page[0]!.blockNumber, index: page[0]!.index });

    expect(page).toEqual(block(2n).logs);
    expect(next).toEqual(block(1n).logs);
    expect(await storage.addressLogs(chainId, '0xa', 5)).toEqual([]);
  });

  it('lists the logs of all contracts with their time, narrowed by contract and event, and who emitted what', async () => {
    const timed = (number: bigint) => ({ ...block(number).logs[0]!, timestamp: header(number).timestamp });

    expect(await storage.chainLogs(chainId, 5)).toEqual([timed(2n), timed(1n)]);
    expect(await storage.chainLogs(chainId, 5, {}, { blockNumber: 2n, index: 0 })).toEqual([timed(1n)]);
    expect(await storage.chainLogs(chainId, 1, { address: '0xb', topics: ['0x1', '0x9'] })).toEqual([timed(2n)]);
    expect(await storage.chainLogs(chainId, 5, { address: '0xa' })).toEqual([]);
    expect(await storage.chainLogs(chainId, 5, { topics: ['0x2'] })).toEqual([]);
    expect(await storage.chainLogs(chainId, 5, { topics: [] })).toEqual([]);
    expect(await storage.emittedEvents(chainId)).toEqual([{ address: '0xb', topic0: '0x1' }]);
  });

  it('stores contract creations, direct and by contracts, and finds them by block range', async () => {
    const creation = (address: string, number: bigint, direct: boolean) =>
      ({ chainId, address, blockNumber: number, transactionHash: `0xt${number}`, creator: direct ? '0xa' : '0xb', direct });
    await storage.saveBlocks(chainId, [
      { ...block(3n), contractCreations: [creation('0xc3', 3n, true)] },
      { ...block(4n), contractCreations: [creation('0xc4', 4n, false), creation('0xd4', 4n, false)] }
    ]);

    expect(await storage.createdContracts(chainId)).toEqual(['0xc3', '0xc4', '0xd4']);
    expect(await storage.createdContracts(chainId, { from: 4n, to: 4n })).toEqual(['0xc4', '0xd4']);
    expect(await storage.contractCreation(chainId, '0xc4')).toEqual(creation('0xc4', 4n, false));
    expect(await storage.contractCreation(chainId, '0xff')).toBeNull();
    // The creating transaction belongs to the created contract's transactions.
    expect((await storage.addressTransactions(chainId, '0xd4', 10)).map((tx) => tx.hash)).toEqual(['0xt4']);
  });

  it('forgets the chain after a reset', async () => {
    await storage.clearChain(chainId);

    expect(await storage.cursor(chainId)).toBeNull();
    expect(await storage.latestBlocks(chainId, 10)).toEqual([]);
    expect(await storage.createdContracts(chainId)).toEqual([]);
  });
});

describe.skipIf(!url)('PostgresStorage tokens and verification (integration)', () => {
  const tokenChain = `${chainId}-tokens`;
  const ZERO = `0x${'0'.repeat(40)}`;
  const [A, B, C] = ['0xa', '0xb', '0xc'].map((p) => p.padEnd(42, p.slice(2)));
  let storage: PostgresStorage;
  let logIndex = 0;

  const transfer = (token: string, standard: TokenStandard, from: string, to: string, value: bigint, tokenId: bigint | null, batchIndex = 0) => ({
    chainId: tokenChain, blockNumber: 1n, logIndex: batchIndex === 0 ? logIndex++ : logIndex - 1, batchIndex,
    transactionHash: '0xtt', token, standard, from, to, value, tokenId
  });

  beforeAll(async () => {
    storage = new PostgresStorage(url!);
    await storage.migrate();
    const transfers = [
      transfer('0x20', 'ERC-20', ZERO, A!, 100n, null),
      transfer('0x20', 'ERC-20', A!, B!, 30n, null),
      transfer('0x20', 'ERC-20', B!, C!, 10n, null),
      transfer('0x721', 'ERC-721', ZERO, A!, 1n, 1n),
      transfer('0x721', 'ERC-721', ZERO, A!, 1n, 2n),
      transfer('0x721', 'ERC-721', A!, B!, 1n, 1n),
      transfer('0x1155', 'ERC-1155', ZERO, A!, 5n, 1n),
      transfer('0x1155', 'ERC-1155', A!, B!, 2n, 1n),
      transfer('0x1155', 'ERC-1155', A!, B!, 4n, 9n, 1)
    ];
    await storage.saveBlocks(tokenChain, [
      { family: 'evm', header: { ...header(0n), chainId: tokenChain }, transactions: [], logs: [], tokenTransfers: [], contractCreations: [] },
      { family: 'evm', header: { ...header(1n), chainId: tokenChain }, transactions: [], logs: [], tokenTransfers: transfers, contractCreations: [] }
    ]);
  });

  afterAll(async () => {
    await storage.clearChain(tokenChain);
    await storage.close();
  });

  it('computes holders from transfers for each standard', async () => {
    expect(await storage.tokenHolders(tokenChain, '0x20', 10)).toEqual([
      { holder: A, tokenId: null, balance: 70n },
      { holder: B, tokenId: null, balance: 20n },
      { holder: C, tokenId: null, balance: 10n }
    ]);
    expect(await storage.tokenHolders(tokenChain, '0x721', 10)).toEqual([
      { holder: A, tokenId: null, balance: 1n },
      { holder: B, tokenId: null, balance: 1n }
    ]);
    expect(await storage.tokenHolders(tokenChain, '0x1155', 10)).toEqual([
      { holder: B, tokenId: 9n, balance: 4n },
      { holder: A, tokenId: 1n, balance: 3n },
      { holder: B, tokenId: 1n, balance: 2n }
    ]);
    expect(await storage.tokenStandard(tokenChain, '0x721')).toBe('ERC-721');
  });

  it('counts the holders and tells what an address holds of each token', async () => {
    expect(await storage.tokenHolderCount(tokenChain, '0x20')).toBe(3);
    expect(await storage.tokenHolderCount(tokenChain, '0x721')).toBe(2);
    expect(await storage.tokenHolderCount(tokenChain, '0x1155')).toBe(3);
    expect(await storage.tokenHolderCount(tokenChain, '0x99')).toBe(0);

    expect(await storage.addressTokenBalances(tokenChain, A!)).toEqual([
      { token: '0x1155', standard: 'ERC-1155', tokenId: 1n, balance: 3n },
      { token: '0x20', standard: 'ERC-20', tokenId: null, balance: 70n },
      { token: '0x721', standard: 'ERC-721', tokenId: null, balance: 1n }
    ]);
    expect(await storage.addressTokenBalances(tokenChain, B!)).toEqual([
      { token: '0x1155', standard: 'ERC-1155', tokenId: 1n, balance: 2n },
      { token: '0x1155', standard: 'ERC-1155', tokenId: 9n, balance: 4n },
      { token: '0x20', standard: 'ERC-20', tokenId: null, balance: 20n },
      { token: '0x721', standard: 'ERC-721', tokenId: null, balance: 1n }
    ]);
    expect(await storage.addressTokenBalances(tokenChain, ZERO)).toEqual([]);
  });

  it('pages token transfers from a position, batches included', async () => {
    const first = await storage.addressTokenTransfers(tokenChain, B!, 2);
    const rest = await storage.addressTokenTransfers(tokenChain, B!, 10, first.at(-1));

    expect(first.map((t) => [t.logIndex, t.batchIndex])).toEqual([[7, 1], [7, 0]]);
    expect(rest.map((t) => [t.logIndex, t.batchIndex])).toEqual([[5, 0], [2, 0], [1, 0]]);
  });

  it('keeps the artifacts it read until more are saved', async () => {
    const first = await storage.artifacts();
    expect(await storage.artifacts()).toBe(first);

    const artifact = { id: `it-copy-${Date.now()}`, name: 'C', sourcePath: 'src/C.sol', compiler: null, abi: [], runtimeCode: '0x01', maskedRanges: [], storageLayout: null };
    await storage.saveArtifacts([artifact]);
    const after = await storage.artifacts();
    expect(after).not.toBe(first);
    expect(after.some((a) => a.id === artifact.id)).toBe(true);
  });

  it('keeps artifacts but forgets verifications when the chain is reset', async () => {
    const artifact = {
      id: `it-${Date.now()}`, name: 'Counter', sourcePath: 'src/Counter.sol', compiler: '0.8.24',
      abi: [{ type: 'function', name: 'f', inputs: [] }], runtimeCode: '0x6080', maskedRanges: [{ start: 1, length: 1 }],
      storageLayout: { storage: [{ label: 'x', slot: '0', offset: 0, type: 't_uint8' }], types: { t_uint8: { encoding: 'inplace' as const, label: 'uint8', numberOfBytes: '1' } } }
    };
    await storage.saveArtifacts([artifact]);
    await storage.saveVerifiedContract(tokenChain, A!, artifact.id, 'partial');

    expect(await storage.verifiedContract(tokenChain, A!)).toEqual({ chainId: tokenChain, address: A, match: 'partial', artifact });
    expect(await storage.verifiedContracts(tokenChain, [])).toEqual([]);

    await storage.clearChain(tokenChain);
    expect(await storage.verifiedContract(tokenChain, A!)).toBeNull();
    expect((await storage.artifacts()).some((a) => a.id === artifact.id)).toBe(true);
  });
  it('lists contracts seen but not verified, most recently active first, and how they were created', async () => {
    const seenChain = `${chainId}-seen`;
    const [C, D, E] = ['c', 'd', 'e'].map((x) => `0x${x.repeat(40)}`) as [string, string, string];
    const at = (number: bigint, emitters: string[], created: string[]): BlockData => ({
      family: 'evm',
      header: { ...header(number), chainId: seenChain, transactionCount: 0 },
      transactions: [],
      logs: emitters.map((address, index) => ({ chainId: seenChain, blockNumber: number, index, transactionHash: `0xs${number}`, address, topics: ['0x1'], data: '0x' })),
      tokenTransfers: [],
      contractCreations: created.map((address) => ({ chainId: seenChain, address, blockNumber: number, transactionHash: `0xs${number}`, creator: '0xa', direct: true }))
    });
    await storage.saveBlocks(seenChain, [at(5n, [C], [D]), at(6n, [D], []), at(7n, [C, E], [])]);
    try {
      const all = await storage.unverifiedContracts(seenChain, 10, { events: true });
      const first = await storage.unverifiedContracts(seenChain, 1, { events: true });

      expect(await storage.firstBlock(seenChain)).toBe(5n);
      expect(all).toEqual([
        { address: E, lastBlock: 7n, created: false },
        { address: C, lastBlock: 7n, created: false },
        { address: D, lastBlock: 6n, created: true }
      ]);
      expect(await storage.unverifiedContracts(seenChain, 10, { events: true, before: first.at(-1) })).toEqual(all.slice(1));
      expect(await storage.unverifiedContracts(seenChain, 10, { events: false })).toEqual([{ address: D, lastBlock: 5n, created: true }]);
      expect(await storage.contractCreations(seenChain, [D, C])).toMatchObject([{ address: D, blockNumber: 5n, transactionHash: '0xs5' }]);
      expect(await storage.contractCreations(seenChain, [])).toEqual([]);

      const artifact = { id: `it-seen-${Date.now()}`, name: 'E', sourcePath: 'src/E.sol', compiler: null, abi: [], runtimeCode: '0x00', maskedRanges: [], storageLayout: null };
      await storage.saveArtifacts([artifact]);
      await storage.saveVerifiedContract(seenChain, E, artifact.id, 'full');
      expect((await storage.unverifiedContracts(seenChain, 10, { events: true })).map((contract) => contract.address)).toEqual([C, D]);
    } finally {
      await storage.clearChain(seenChain);
    }
  });
  it('forgets the blocks above a block after a reorg, with what came with them', async () => {
    const reorgChain = `${chainId}-reorg`;
    const created = `0x${'f'.repeat(40)}`;
    const at = (number: bigint): BlockData => ({
      ...block(number),
      header: { ...header(number), chainId: reorgChain },
      contractCreations: number === 3n ? [{ chainId: reorgChain, address: created, blockNumber: 3n, transactionHash: '0xt3', creator: '0xa', direct: true }] : []
    });
    await storage.saveBlocks(reorgChain, [at(0n), at(1n), at(2n), at(3n)]);
    const artifact = { id: `it-reorg-${Date.now()}`, name: 'R', sourcePath: 'src/R.sol', compiler: null, abi: [], runtimeCode: '0x03', maskedRanges: [], storageLayout: null };
    await storage.saveArtifacts([artifact]);
    await storage.saveVerifiedContract(reorgChain, created, artifact.id, 'full');
    try {
      await storage.rewindTo(reorgChain, 1n);

      expect(await storage.cursor(reorgChain)).toEqual({ number: 1n, hash: '0x1' });
      expect((await storage.latestBlocks(reorgChain, 10)).map((b) => b.number)).toEqual([1n, 0n]);
      expect(await storage.transaction(reorgChain, '0xt2')).toBeNull();
      expect(await storage.verifiedContract(reorgChain, created)).toBeNull();
      expect(await storage.createdContracts(reorgChain)).toEqual([]);
    } finally {
      await storage.clearChain(reorgChain);
    }
  });

  it('keeps the artifacts when the schema version changes, and reads the rest anew', async () => {
    const artifact = { id: `it-keep-${Date.now()}`, name: 'K', sourcePath: 'src/K.sol', compiler: null, abi: [], runtimeCode: '0x02', maskedRanges: [], storageLayout: null };
    await storage.saveArtifacts([artifact]);
    // As if an older Hearth had made the tables.
    const raw = (storage as unknown as { sql: (strings: TemplateStringsArray) => Promise<unknown> }).sql;
    await raw`UPDATE hearth_schema SET version = 0`;
    await storage.migrate();

    expect((await storage.artifacts()).some((a) => a.id === artifact.id)).toBe(true);
    expect(await storage.cursor(chainId)).toBeNull();
  });
});
