import { execFileSync, type ChildProcess } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { encodeDeployData, encodeFunctionData, getContractAddress, type Abi, type Hex } from 'viem';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { AnvilAdapter } from '../src/families/evm/adapters/anvil/anvil-adapter.ts';
import { ArtifactDirectories, EvmVerifier } from '../src/families/evm/verifier.ts';
import { Indexer } from '../src/indexer/indexer.ts';
import { createApp } from '../src/server/app.ts';
import { LiveHub } from '../src/server/live.ts';
import { MemoryStorage } from '../src/storage/memory/memory-storage.ts';
import { startAnvil, stopAnvil } from './anvil.ts';

// Builds the test contracts with forge (offline, cached compiler) and runs them on an `anvil` of its own.
const FIXTURES = join(import.meta.dirname, 'fixtures', 'contracts');
const SOURCE = readFileSync(join(FIXTURES, 'src', 'HearthTestToken.sol'), 'utf8').split('\n');
/** The place of the first line of the test contracts that holds `text`. */
const sourceLine = (text: string) => ({ path: 'src/HearthTestToken.sol', line: SOURCE.findIndex((line) => line.includes(text)) + 1 });

function hasForge(): boolean {
  try {
    execFileSync('forge', ['--version'], { stdio: 'ignore' });
    return true;
  } catch {
    return false;
  }
}

describe.skipIf(!hasForge())('Contracts on Anvil (integration)', () => {
  let anvil: ChildProcess;
  let port: number;
  let api: (path: string) => Promise<Record<string, unknown>>;
  let post: (path: string, body: unknown) => Promise<{ status: number; body: Record<string, unknown> }>;
  const hashes: Record<string, string> = {};
  let token = '';
  let caller = '';
  let factory = '';
  let library = '';
  /** Tokens the factory created: kept by `create`, kept by `createTwice`, undone in `createTwice`. */
  let created: [string, string, string] = ['', '', ''];
  let accounts: string[] = [];
  let adapter: AnvilAdapter;
  let storage: MemoryStorage;

  const rpc = async (method: string, params: unknown[] = []): Promise<unknown> => {
    const response = await fetch(`http://127.0.0.1:${port}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params })
    });
    return ((await response.json()) as { result: unknown }).result;
  };
  const send = (from: string, to: string | null, data: Hex, value = '0x0') =>
    rpc('eth_sendTransaction', [{ from, ...(to ? { to } : {}), data, value, gas: '0x200000' }]) as Promise<string>;
  /** The receipt once the transaction is mined; under load Anvil may answer a moment after the hash. */
  const receipt = async (hash: string) => {
    for (let i = 0; i < 200; i++) {
      const found = (await rpc('eth_getTransactionReceipt', [hash])) as { contractAddress: string; status: string } | null;
      if (found) return found;
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
    throw new Error(`No receipt for ${hash} after 10 s`);
  };
  const artifact = (name: string) =>
    JSON.parse(readFileSync(join(FIXTURES, 'out', 'HearthTestToken.sol', `${name}.json`), 'utf8')) as { abi: Abi; bytecode: { object: Hex } };

  beforeAll(async () => {
    execFileSync('forge', ['build', '--offline', '--root', FIXTURES], { stdio: 'ignore' });
    ({ process: anvil, port } = await startAnvil());
    accounts = (await rpc('eth_accounts')) as string[];
    const [owner, other, third] = accounts as [string, string, string];

    const tokenArtifact = artifact('HearthTestToken');
    const callerArtifact = artifact('HearthTestCaller');
    const call = (functionName: string, args: unknown[]) => encodeFunctionData({ abi: tokenArtifact.abi, functionName, args });
    token = (await receipt(await send(owner, null, encodeDeployData({ ...tokenArtifact, bytecode: tokenArtifact.bytecode.object, args: [1000n] })))).contractAddress;
    caller = (await receipt(await send(owner, null, callerArtifact.bytecode.object))).contractAddress;
    hashes['transfer'] = await send(owner, token, call('transfer', [other, 300n]));
    hashes['overspend'] = await send(owner, caller, encodeFunctionData({ abi: callerArtifact.abi, functionName: 'overspend', args: [token] }));
    hashes['foreignMint'] = await send(other, token, call('mint', [third, 5n]));
    hashes['mint'] = await send(owner, token, call('mint', [third, 7n]));

    const factoryArtifact = artifact('HearthTestFactory');
    const make = (functionName: string) => encodeFunctionData({ abi: factoryArtifact.abi, functionName, args: [50n] });
    factory = (await receipt(await send(owner, null, factoryArtifact.bytecode.object))).contractAddress;
    library = (await receipt(await send(owner, null, artifact('HearthTestLib').bytecode.object))).contractAddress;
    hashes['create'] = await send(owner, factory, make('create'));
    hashes['createAndFail'] = await send(owner, factory, make('createAndFail'));
    hashes['createTwice'] = await send(owner, factory, make('createTwice'));
    // A contract's first creation uses nonce 1; an undone creation gives its nonce back.
    const byFactory = (nonce: bigint) => getContractAddress({ from: factory as Hex, nonce }).toLowerCase();
    created = [byFactory(1n), byFactory(2n), byFactory(3n)];

    // Every transaction mined before the blocks are read.
    for (const hash of Object.values(hashes)) await receipt(hash);
    adapter = new AnvilAdapter('test', `http://127.0.0.1:${port}`);
    storage = new MemoryStorage();
    await new Indexer(adapter, storage, () => {}).tick();
    const directories = new ArtifactDirectories([join(FIXTURES, 'out')], storage);
    await directories.refresh();
    await new EvmVerifier(adapter, storage).verifyCreatedContracts();
    const app = createApp({ chains: [adapter], storage, live: new LiveHub(), sources: (id) => directories.sourcesOf(id), sourceLines: (artifact) => directories.sourceLinesOf(artifact) });
    api = async (path) => (await (await app.request(`/api/chains/test${path}`)).json()) as Record<string, unknown>;
    post = async (path, body) => {
      const response = await app.request(`/api/chains/test${path}`, { method: 'POST', body: JSON.stringify(body), headers: { 'content-type': 'application/json' } });
      return { status: response.status, body: (await response.json()) as Record<string, unknown> };
    };
  }, 60000);

  afterAll(async () => {
    if (anvil) await stopAnvil(anvil);
  });

  it('verifies every created contract fully: immutables, a library and what the factory created included', async () => {
    const contracts = (await api('/contracts')) as unknown as { address: string; name: string; match: string }[];

    expect(contracts.map(({ address, name, match }) => [address, name, match]).sort()).toEqual(
      [
        [token, 'HearthTestToken', 'full'],
        [caller, 'HearthTestCaller', 'full'],
        [factory, 'HearthTestFactory', 'full'],
        [library, 'HearthTestLib', 'full'],
        [created[0], 'HearthTestToken', 'full'],
        [created[1], 'HearthTestToken', 'full']
      ].sort()
    );
  });

  it('verifies addresses whose creation it never read, as named ones before the start block, and skips those without code', async () => {
    // Nothing indexed, only the artifacts known: as when the contracts were deployed before the first indexed block.
    const fresh = new MemoryStorage();
    await new ArtifactDirectories([join(FIXTURES, 'out')], fresh).refresh();
    const verifier = new EvmVerifier(adapter, fresh);

    expect(await verifier.verifyAddresses([token, caller, accounts[0]!])).toBe(2);
    expect((await fresh.verifiedContracts('test')).map(({ address, artifact }) => [address, artifact.name]).sort()).toEqual(
      [
        [token, 'HearthTestToken'],
        [caller, 'HearthTestCaller']
      ].sort()
    );
    expect(await verifier.verifyAddresses([token, caller])).toBe(0);
  });

  it('tells version and creation of each verified contract and has none left unverified', async () => {
    const contracts = (await api('/contracts')) as unknown as { address: string; version: string; creation: unknown }[];

    expect(contracts.find((contract) => contract.address === token)).toMatchObject({
      version: expect.stringMatching(/^[0-9a-f]{12}$/),
      creation: { blockNumber: expect.any(String), transactionHash: expect.any(String), timestamp: expect.any(Number) }
    });
    expect(contracts.every((contract) => contract.creation !== null)).toBe(true);
    expect(await api('/contracts/unverified')).toEqual({ contracts: [], next: null });
  });

  it('names the factory as creator of the tokens it created', async () => {
    expect(await api(`/addresses/${created[0]}`)).toMatchObject({
      creation: { creator: factory, direct: false, transactionHash: hashes['create'] },
      transactions: [{ hash: hashes['create'] }]
    });
    expect(await api(`/addresses/${created[1]}`)).toMatchObject({ creation: { creator: factory, transactionHash: hashes['createTwice'] } });
    expect(await api(`/addresses/${token}`)).toMatchObject({ creation: { creator: accounts[0], direct: true } });
  });

  it('shows the sources a verified contract was built from, read from the Foundry project', async () => {
    const sources = (await api(`/addresses/${token}/sources`)) as unknown as { main: string; files: { path: string; content: string }[]; missing: unknown[] };

    expect(sources.main).toBe('src/HearthTestToken.sol');
    expect(sources.files.map((file) => file.path)).toEqual(['src/HearthTestToken.sol']);
    expect(sources.files[0]!.content).toContain('contract HearthTestToken {');
    expect(sources.missing).toEqual([]);
  });

  it('reads view functions of verified contracts against the latest state, a library included', async () => {
    const [owner] = accounts;

    expect(await post(`/addresses/${token}/read`, { signature: 'balanceOf(address)', args: [owner] })).toEqual({
      status: 200,
      body: { outputs: [{ name: 'out0', type: 'uint256', value: '700' }] }
    });
    expect((await post(`/addresses/${token}/read`, { signature: 'name()', args: [] })).body).toEqual({
      outputs: [{ name: 'out0', type: 'string', value: 'Hearth Test Token' }]
    });
    expect((await post(`/addresses/${library}/read`, { signature: 'twice(uint256)', args: ['21'] })).body).toEqual({
      outputs: [{ name: 'out0', type: 'uint256', value: '42' }]
    });
  });

  it('tells what an address holds and how many holders a token has', async () => {
    const [, other, third] = accounts;

    expect(await api(`/addresses/${other}/token-balances`)).toMatchObject({
      balances: [{ token, standard: 'ERC-20', tokenId: null, balance: '300' }],
      tokens: { [token]: { symbol: 'HTT' } }
    });
    expect(await api(`/addresses/${third}/token-balances`)).toMatchObject({ balances: [{ token, balance: '7' }] });
    expect(await api(`/tokens/${token}`)).toMatchObject({ holderCount: 3 });
  });

  it('knows no creation that a failing call undid', async () => {
    expect(await api(`/addresses/${created[2]}`)).toMatchObject({ creation: null, account: { isContract: false } });
  });

  it('decodes the call, the log and the token transfer of a transfer', async () => {
    const [owner, other] = accounts;

    expect(await api(`/transactions/${hashes['transfer']}`)).toMatchObject({
      contract: { name: 'HearthTestToken', match: 'full' },
      call: { name: 'transfer', args: [{ name: 'to', value: other }, { name: 'value', value: '300' }] },
      logs: [{ decoded: { name: 'Transfer', args: [{ value: owner }, { value: other }, { value: '300' }] } }],
      tokenTransfers: [{ standard: 'ERC-20', from: owner, to: other, value: '300' }]
    });
  });

  it('shows the token with its live metadata and the holders after mints and transfers', async () => {
    const [owner, other, third] = accounts;

    expect(await api(`/tokens/${token}`)).toMatchObject({
      standard: 'ERC-20',
      info: { name: 'Hearth Test Token', symbol: 'HTT', decimals: 18 },
      holders: [
        { holder: owner, balance: '700' },
        { holder: other, balance: '300' },
        { holder: third, balance: '7' }
      ]
    });
  });

  it('explains a custom error raised in an inner call and points to the lines of both frames', async () => {
    expect(await api(`/transactions/${hashes['overspend']}/trace`)).toMatchObject({
      trace: {
        contract: 'HearthTestCaller',
        call: { name: 'overspend' },
        source: sourceLine('function overspend('),
        revert: { name: 'NotEnough', args: [{ name: 'available', value: '0' }, { name: 'wanted' }] },
        revertSource: sourceLine('token.transfer(address(1)'),
        calls: [
          {
            contract: 'HearthTestToken', call: { name: 'transfer' }, source: sourceLine('function transfer('),
            revert: { name: 'NotEnough' }, revertSource: sourceLine('revert NotEnough(')
          }
        ]
      }
    });
  });

  it('points from each function of a verified contract to its line, a public variable to its declaration', async () => {
    const { reads, writes } = (await api(`/addresses/${token}/functions`)) as unknown as Record<'reads' | 'writes', { signature: string; source: unknown }[]>;
    const sourceOf = (signature: string) => [...reads, ...writes].find((fn) => fn.signature === signature)?.source;

    expect(sourceOf('transfer(address,uint256)')).toEqual(sourceLine('function transfer('));
    expect(sourceOf('totalSupply()')).toEqual(sourceLine('uint256 public totalSupply'));
  });

  it('explains a require message', async () => {
    const transaction = (await api(`/transactions/${hashes['foreignMint']}`))['transaction'] as { status: string };

    expect(transaction.status).toBe('reverted');
    expect(await api(`/transactions/${hashes['foreignMint']}/trace`)).toMatchObject({
      trace: { revert: { name: 'Error', args: [{ value: 'only the minter' }] } }
    });
  });

  it('names the called functions in transaction lists', async () => {
    const list = (await api('/transactions')) as unknown as { hash: string; methodName: string | null }[];

    expect(list.find((tx) => tx.hash === hashes['mint'])?.methodName).toBe('mint');
  });

  it('reads the state of a contract by the storage layout of its artifact', async () => {
    const [owner] = accounts as [string];
    const store = (await receipt(await send(owner, null, artifact('HearthTestStore').bytecode.object))).contractAddress.toLowerCase();

    const { layout, variables } = (await api(`/addresses/${store}/storage`)) as { layout: boolean; variables: { label: string; value: unknown; note: string | null; members?: { label: string; value: unknown }[] }[] };

    expect(layout).toBe(true);
    expect(Object.fromEntries(variables.map((v) => [v.label, v.value ?? v.note]))).toEqual({
      small: '7', flag: true, owner, mode: '1', delta: '-3', tag: '0xdeadbeef', shortText: 'short',
      longText: 'a text longer than thirty-one bytes, so it lives in slots of its own',
      span: null, list: '2 items, not listed', points: 'mapping: its entries cannot be listed'
    });
    expect(variables.find((v) => v.label === 'span')!.members!.map((m) => [m.label, m.value])).toEqual([['start', '1'], ['end', '2'], ['keeper', owner]]);
  });

  it('tries a time-locked call at a later date and leaves the chain as it is', async () => {
    const [owner] = accounts as [string];
    const now = async () => Number(((await rpc('eth_getBlockByNumber', ['latest', false])) as { timestamp: string }).timestamp);
    const unlockTime = (await now()) + 365 * 24 * 3600;
    const lockArtifact = artifact('HearthTestLock');
    const deploy = encodeDeployData({ abi: lockArtifact.abi, bytecode: lockArtifact.bytecode.object, args: [BigInt(unlockTime)] });
    const lock = (await receipt(await send(owner, null, deploy, '0xde0b6b3a7640000'))).contractAddress.toLowerCase();
    const before = { time: await now(), head: await rpc('eth_blockNumber'), balance: await rpc('eth_getBalance', [lock, 'latest']) };
    const withdraw = { signature: 'withdraw()', args: [], from: owner };
    const secondsLeft = { signature: 'secondsLeft()', args: [] };

    expect((await post(`/addresses/${lock}/test-run`, withdraw)).body).toMatchObject({
      success: false,
      trace: {
        contract: 'HearthTestLock', revert: { name: 'StillLocked', args: [{}, { value: String(unlockTime) }] },
        revertSource: sourceLine('revert StillLocked(')
      }
    });
    expect((await post(`/addresses/${lock}/test-run`, { ...withdraw, timestamp: unlockTime })).body).toMatchObject({
      success: true, outputs: [{ name: 'amount', value: '1000000000000000000' }], trace: { calls: [{ to: owner, value: '1000000000000000000' }] }
    });
    expect((await post(`/addresses/${lock}/read`, { ...secondsLeft, timestamp: unlockTime - 60 })).body).toMatchObject({ outputs: [{ value: '60' }] });

    expect({ time: await now(), head: await rpc('eth_blockNumber'), balance: await rpc('eth_getBalance', [lock, 'latest']) }).toEqual(before);
  });

  it('sends writing calls from a node account and, impersonated, from any address', async () => {
    const [owner] = accounts as [string];
    const app = createApp({ chains: [adapter], storage, live: new LiveHub(), devToken: 'test-token' });
    const send = async (path: string, body: unknown) => {
      const response = await app.request(`/api/chains/test${path}`, {
        method: 'POST', body: JSON.stringify(body), headers: { 'content-type': 'application/json', 'x-hearth-dev-token': 'test-token' }
      });
      return { status: response.status, body: (await response.json()) as Record<string, unknown> };
    };
    const balanceOf = async (holder: string) =>
      ((await post(`/addresses/${token}/read`, { signature: 'balanceOf(address)', args: [holder] })).body.outputs as { value: string }[])[0]!.value;
    const transfer = (from: string, to: string, value: string) =>
      send(`/addresses/${token}/write`, { signature: 'transfer(address,uint256)', args: [to, value], from });
    const stranger = `0x${'7'.repeat(40)}`;

    // From an account the node signs for.
    const sent = await transfer(owner, stranger, '50');
    expect(sent).toMatchObject({ status: 200, body: { hash: expect.stringMatching(/^0x[0-9a-f]{64}$/) } });
    expect(await receipt(sent.body.hash as string)).toMatchObject({ status: '0x1' });
    expect(await balanceOf(stranger)).toBe('50');

    // From an address without a key: impersonated, after giving it ether for the gas.
    await send('/dev/balance', { address: stranger, wei: '1000000000000000000' });
    const back = await transfer(stranger, owner, '20');
    expect(await receipt(back.body.hash as string)).toMatchObject({ status: '0x1' });
    expect(await balanceOf(stranger)).toBe('30');

    // One that would revert is not sent.
    expect(await transfer(stranger, owner, '1000')).toMatchObject({
      status: 422, body: { revert: { name: 'NotEnough', args: [{ value: '30' }, { value: '1000' }] } }
    });
  });

  // Last in the file: going back to a waypoint undoes whatever happened after it.
  it('travels forwards and backwards in time and goes back to the state before a jump', async () => {
    const app = createApp({ chains: [adapter], storage: new MemoryStorage(), live: new LiveHub(), devToken: 'test-token' });
    interface DevAnswer {
      latest: { number: string; hash: string; timestamp: number };
      waypoints: { id: string; block: string }[];
    }
    const dev = async (path: string, body?: unknown) => {
      const init = body === undefined ? {} : {
        method: 'POST', body: JSON.stringify(body), headers: { 'content-type': 'application/json', 'x-hearth-dev-token': 'test-token' }
      };
      return (await (await app.request(`/api/chains/test/dev${path}`, init)).json()) as DevAnswer;
    };
    const somebody = `0x${'5'.repeat(40)}`;
    const start = (await dev('')).latest;

    const forward = await dev('/time', { by: 30 * 86400 });
    expect(forward.latest.timestamp - start.timestamp).toBeGreaterThanOrEqual(30 * 86400);
    const back = await dev('/time', { to: start.timestamp - 86400 });
    // The clock runs on between setting it and mining, so allow a few seconds.
    expect(back.latest.timestamp - (start.timestamp - 86400)).toBeLessThan(5);
    await dev('/balance', { address: somebody, wei: '1000000000000000000' });
    expect(await rpc('eth_getBalance', [somebody, 'latest'])).toBe('0xde0b6b3a7640000');
    expect(Number((await dev('/mine', { blocks: 2 })).latest.number)).toBe(Number(start.number) + 4);

    const { waypoints } = await dev('');
    expect(waypoints.map((p) => p.block)).toEqual([start.number, String(Number(start.number) + 1)]);
    expect((await dev('/back', { id: waypoints[0]!.id })).latest).toEqual(start);
    expect(await rpc('eth_getBalance', [somebody, 'latest'])).toBe('0x0');
    expect((await dev('')).waypoints).toEqual([]);
  });
});
