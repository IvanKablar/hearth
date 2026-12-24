import { decodeFunctionData, encodeAbiParameters, encodeErrorResult, encodeEventTopics, encodeFunctionData, parseAbi } from 'viem';
import { describe, expect, it, vi } from 'vitest';
import type {
  BlockData,
  BlockHeader,
  CallRequest,
  CallResult,
  ChainAdapter,
  DevControls,
  DevTransaction,
  EvmAccount,
  EvmCallFrame,
  EvmLog,
  EvmStep
} from '../core/index.ts';
import { ANVIL_CAPABILITIES } from '../families/evm/adapters/anvil/anvil-adapter.ts';
import { tokenTransfersOf } from '../families/evm/token-transfers.ts';
import { parseArtifact } from '../families/evm/verification.ts';
import { EvmVerifier } from '../families/evm/verifier.ts';
import { MemoryStorage } from '../storage/memory/memory-storage.ts';
import type { SourceLines } from '../families/evm/source-lines.ts';
import { createApp, type AppDeps } from './app.ts';
import { LiveHub } from './live.ts';

const chain = { id: 'anvil-local', family: 'evm' as const, name: 'Anvil anvil-local' };
const ALICE = `0x${'a'.repeat(40)}`;
const BOB = `0x${'b'.repeat(40)}`;
const hashOf = (n: bigint, kind: string) => `0x${kind}${n.toString().padStart(63, '0')}`;

/** Block `n`; from block 1 on, each block holds one transfer from Alice to Bob with one log. */
const block = (n: bigint): BlockData => {
  const txHash = hashOf(n, 'e');
  const transactions =
    n === 0n
      ? []
      : [{
          chainId: chain.id, hash: txHash, blockNumber: n, index: 0, from: ALICE, to: BOB, createdContract: null,
          value: 10n ** 18n, nonce: Number(n) - 1, input: '0x', status: 'success' as const, gasUsed: 21000n, gasPrice: 1n
        }];
  const logs =
    n === 0n
      ? []
      : [{ chainId: chain.id, blockNumber: n, index: 0, transactionHash: txHash, address: BOB, topics: ['0x01'], data: '0x' }];
  return {
    family: 'evm',
    header: {
      chainId: chain.id,
      number: n,
      hash: hashOf(n, 'b'),
      parentHash: hashOf(n - 1n, 'b'),
      timestamp: 1700000000 + Number(n),
      transactionCount: transactions.length
    },
    transactions,
    logs,
    tokenTransfers: [],
    contractCreations: []
  };
};

const TOKEN = `0x${'c'.repeat(40)}`;
const TOKEN_ABI = parseAbi([
  'function transfer(address to, uint256 value) returns (bool)',
  'function balanceOf(address owner) view returns (uint256)',
  'function name() view returns (string)',
  'event Transfer(address indexed from, address indexed to, uint256 value)',
  'error NotEnough(uint256 available, uint256 wanted)'
]);
/** Deployed code of the token: some code, then Solidity's metadata (a CBOR map and its length). */
const TOKEN_CODE = `0x6080604052${'a2'}${'11'.repeat(0x32)}0033`;
const TOKEN_ARTIFACT = {
  abi: TOKEN_ABI,
  deployedBytecode: { object: TOKEN_CODE, linkReferences: {}, immutableReferences: {} },
  metadata: { compiler: { version: '0.8.24' }, settings: { compilationTarget: { 'src/Token.sol': 'Token' } } }
};

/** Block `n` of a token chain: Alice sends Bob `n` tokens. */
const tokenBlock = (n: bigint): BlockData => {
  const hash = hashOf(n, 'f');
  const logs: EvmLog[] = [{
    chainId: chain.id, blockNumber: n, index: 0, transactionHash: hash, address: TOKEN,
    topics: encodeEventTopics({ abi: TOKEN_ABI, eventName: 'Transfer', args: { from: ALICE as `0x${string}`, to: BOB as `0x${string}` } }) as string[],
    data: encodeAbiParameters([{ type: 'uint256' }], [n])
  }];
  return {
    family: 'evm',
    header: { chainId: chain.id, number: n, hash: hashOf(n, 'd'), parentHash: hashOf(n - 1n, 'd'), timestamp: 1700000000, transactionCount: 1 },
    transactions: [{
      chainId: chain.id, hash, blockNumber: n, index: 0, from: ALICE, to: TOKEN, createdContract: null, value: 0n, nonce: Number(n),
      input: encodeFunctionData({ abi: TOKEN_ABI, functionName: 'transfer', args: [BOB as `0x${string}`, n] }),
      status: 'success', gasUsed: 50000n, gasPrice: 1n
    }],
    logs,
    tokenTransfers: tokenTransfersOf(logs),
    contractCreations: []
  };
};

interface Options {
  account?: (address: string) => Promise<EvmAccount>;
  trace?: EvmCallFrame | null;
  traces?: boolean;
  chainEvents?: boolean;
  call?: (request: CallRequest) => Promise<CallResult>;
  traceCall?: (request: CallRequest) => Promise<EvmCallFrame>;
  callsAtOtherTimes?: boolean;
  dev?: DevControls;
  block?: (number: bigint) => Promise<BlockHeader | null>;
  /** The dev token; `TEST_TOKEN` unless set or read-only. */
  devToken?: string;
  readOnly?: boolean;
  hostnames?: readonly string[] | null;
  traceGas?: bigint;
  onChange?: (change: string) => void;
  devSnapshots?: boolean;
  storageAt?: (address: string, slot: bigint) => Promise<string>;
  sources?: AppDeps['sources'];
  sourceLines?: AppDeps['sourceLines'];
  steps?: (hash: string) => Promise<readonly EvmStep[] | null>;
  stepsOfCall?: (request: CallRequest) => Promise<readonly EvmStep[]>;
}

/** The token Hearth runs with in these tests unless they set another or run read-only. */
const TEST_TOKEN = 'test-token';

function setup({
  account, trace = null, traces = true, chainEvents = true, call, traceCall, callsAtOtherTimes = true, dev, block: blockOf, devToken, readOnly = false,
  hostnames, traceGas, onChange, devSnapshots, storageAt, sources, sourceLines, steps, stepsOfCall
}: Options = {}) {
  const token = readOnly ? undefined : (devToken ?? TEST_TOKEN);
  const adapter: ChainAdapter = {
    chain,
    capabilities: { ...ANVIL_CAPABILITIES, traces, chainEvents },
    headNumber: async () => 0n,
    block: blockOf ?? (async () => null),
    blockData: async () => null,
    account: account ?? (async (address) => ({ address, balance: 7n, nonce: 3, isContract: address === TOKEN })),
    code: async (address) => (address === TOKEN ? TOKEN_CODE : '0x'),
    tokenInfo: async (address) => ({ address, name: 'Token', symbol: 'TOK', decimals: 2 }),
    trace: async () => trace,
    call: call ?? (async () => ({ success: true, output: '0x', error: null })),
    traceCall: traceCall ?? (async () => Promise.reject(new Error('no trace'))),
    callsAtOtherTimes: async () => callsAtOtherTimes,
    storageAt: storageAt ?? (async () => `0x${'0'.repeat(64)}`),
    steps: steps ?? (async () => null),
    stepsOfCall: stepsOfCall ?? (async () => []),
    ...(dev ? { dev } : {})
  };
  const storage = new MemoryStorage();
  const app = createApp({
    chains: [adapter], storage, live: new LiveHub(), devToken: token, devSnapshots, hostnames, ...(traceGas === undefined ? {} : { traceGas }),
    ...(onChange ? { onChange } : {}),
    ...(sources ? { sources } : {}), ...(sourceLines ? { sourceLines } : {})
  });
  const get = async (path: string) => {
    const response = await app.request(path);
    return { status: response.status, body: (await response.json()) as Record<string, unknown> & unknown[] };
  };
  const post = async (path: string, body: string, headers: Record<string, string> = {}) => {
    const response = await app.request(path, { method: 'POST', body, headers: { 'content-type': 'application/json', ...headers } });
    return { status: response.status, body: (await response.json()) as Record<string, unknown> };
  };
  /** An artifact upload, a change: with the token Hearth runs with. */
  const upload = (address: string, body: string) =>
    post(`/api/chains/anvil-local/contracts/${address}/verification`, body, { 'x-hearth-dev-token': token ?? '' });
  return { app, adapter, storage, get, post, upload };
}

async function withBlocks(count: number) {
  const env = setup();
  await env.storage.saveBlocks(chain.id, Array.from({ length: count }, (_, i) => block(BigInt(i))));
  return env;
}

describe('API', () => {
  it('streams live events unbuffered, also behind nginx', async () => {
    const response = await setup().app.request('/api/chains/anvil-local/stream');

    expect(response.headers.get('content-type')).toContain('text/event-stream');
    expect(response.headers.get('x-accel-buffering')).toBe('no');
    await response.body?.cancel();
  });

  it('reports its health', async () => {
    expect(await setup().get('/api/health')).toEqual({ status: 200, body: { status: 'ok' } });
  });

  it('asks for the password on every path when one is set', async () => {
    const app = createApp({ chains: [setup().adapter], storage: new MemoryStorage(), live: new LiveHub(), password: 'open sésame:1', devToken: 'dev' });
    app.get('/', (c) => c.text('the page'));
    const request = (path: string, credentials?: string, init: RequestInit = {}) =>
      app.request(path, { ...init, headers: credentials ? { authorization: `Basic ${Buffer.from(credentials).toString('base64')}` } : {} });

    for (const path of ['/', '/api/health', '/api/chains/anvil-local/blocks', '/api/chains/anvil-local/stream']) {
      const refused = await request(path);
      expect([path, refused.status]).toEqual([path, 401]);
      expect(refused.headers.get('www-authenticate')).toBe('Basic realm="Hearth"');
      expect((await request(path, 'mallory:wrong')).status).toBe(401);
    }
    expect(await (await request('/', 'anyone:open sésame:1')).text()).toBe('the page');
    expect((await request('/api/health', ':open sésame:1')).status).toBe(200);
    // The password lets people read; changing the chain still takes the dev token.
    expect((await request('/api/chains/anvil-local/dev/mine', 'anyone:open sésame:1', { method: 'POST' })).status).not.toBe(200);
  });

  it('turns a client away after too many wrong passwords; behind a local proxy by the address it forwards', async () => {
    const app = createApp({ chains: [setup().adapter], storage: new MemoryStorage(), live: new LiveHub(), password: 'right' });
    // As served by Node: the connection's address, here that of a proxy on this machine.
    const from = (address: string) => ({ incoming: { socket: { remoteAddress: address, remotePort: 1, remoteFamily: 'IPv4' } } });
    const login = (password: string, forwarded: string, address = '127.0.0.1') =>
      app.request(
        '/api/health',
        { headers: { authorization: `Basic ${Buffer.from(`x:${password}`).toString('base64')}`, 'x-forwarded-for': forwarded } },
        from(address)
      );

    for (let i = 0; i < 10; i++) expect((await login('wrong', '198.51.100.7')).status).toBe(401);
    const away = await login('right', '198.51.100.7');
    expect(away.status).toBe(429);
    expect(Number(away.headers.get('retry-after'))).toBeGreaterThan(0);
    expect((await login('right', '198.51.100.8')).status).toBe(200);
    // From elsewhere the header could be made up: the connection's own address counts.
    for (let i = 0; i < 10; i++) await login('wrong', `203.0.113.${i}`, '192.0.2.1');
    expect((await login('right', '203.0.113.99', '192.0.2.1')).status).toBe(429);
    expect((await login('right', '203.0.113.99', '192.0.2.2')).status).toBe(200);
  });

  it('serves the names for addresses, or none when nothing names them', async () => {
    const named = createApp({ chains: [setup().adapter], storage: new MemoryStorage(), live: new LiveHub(), labels: async () => ({ [ALICE]: 'Owner' }) });

    expect(await (await named.request('/api/chains/anvil-local/labels')).json()).toEqual({ [ALICE]: 'Owner' });
    expect((await setup().get('/api/chains/anvil-local/labels')).body).toEqual({});
  });

  it('lists the chains with their capabilities', async () => {
    expect((await setup().get('/api/chains')).body).toEqual([{ ...chain, capabilities: ANVIL_CAPABILITIES, readOnly: false, firstBlock: null }]);
    expect((await (await withBlocks(3)).get('/api/chains')).body).toMatchObject([{ firstBlock: '0' }]);
    expect((await setup({ readOnly: true }).get('/api/chains')).body).toMatchObject([{ readOnly: true }]);
  });

  it('returns the newest blocks first, with numbers as strings', async () => {
    const { get } = await withBlocks(4);

    const { body } = await get('/api/chains/anvil-local/blocks?limit=2');

    expect((body as unknown as { number: string }[]).map((b) => b.number)).toEqual(['3', '2']);
  });

  it('answers 404 for an unknown chain', async () => {
    expect((await setup().get('/api/chains/unknown/blocks')).status).toBe(404);
  });

  it('returns a block by number or hash with its transactions', async () => {
    const { get } = await withBlocks(3);

    const byNumber = await get('/api/chains/anvil-local/blocks/2');
    const byHash = await get(`/api/chains/anvil-local/blocks/${hashOf(2n, 'b')}`);

    expect(byNumber.body).toMatchObject({ block: { number: '2' }, transactions: [{ value: '1000000000000000000' }] });
    expect(byHash.body).toEqual(byNumber.body);
    expect((await get('/api/chains/anvil-local/blocks/9')).status).toBe(404);
  });

  it('returns a transaction with its logs', async () => {
    const { get } = await withBlocks(2);

    const { body } = await get(`/api/chains/anvil-local/transactions/${hashOf(1n, 'e')}`);

    expect(body).toMatchObject({ transaction: { from: ALICE, to: BOB }, logs: [{ address: BOB, topics: ['0x01'] }] });
  });

  it('returns an address with its live state and its transactions page by page', async () => {
    const { get } = await withBlocks(6);

    const first = await get(`/api/chains/anvil-local/addresses/${BOB.toUpperCase().replace('0X', '0x')}?limit=3`);
    const second = await get(`/api/chains/anvil-local/addresses/${BOB}?limit=3&before=${String(first.body['next'])}`);

    expect(first.body).toMatchObject({ address: BOB, account: { balance: '7', nonce: 3 }, next: '3-0' });
    const numbers = (page: typeof first) => (page.body['transactions'] as { blockNumber: string }[]).map((t) => t.blockNumber);
    expect(numbers(first)).toEqual(['5', '4', '3']);
    expect(numbers(second)).toEqual(['2', '1']);
    expect(second.body['next']).toBeNull();
  });

  it('still returns the stored transactions of an address when the node is down', async () => {
    const env = setup({ account: () => Promise.reject(new Error('HTTP request failed')) });
    await env.storage.saveBlocks(chain.id, [block(0n), block(1n)]);

    const { body } = await env.get(`/api/chains/anvil-local/addresses/${ALICE}`);

    expect(body['account']).toBeNull();
    expect(body['transactions']).toHaveLength(1);
  });

  it('lists the events of all contracts, newest first, named by any verified ABI and narrowed by contract and event', async () => {
    const PROXY = `0x${'d'.repeat(40)}`;
    const OPENED = parseAbi(['event Opened(uint256 id)']);
    const opened = { topics: encodeEventTopics({ abi: OPENED, eventName: 'Opened' }) as string[], data: encodeAbiParameters([{ type: 'uint256' }], [9n]) };
    const env = setup();
    // Block 1: a token transfer. Block 2: a proxy emits an event only the token's ABI knows. Block 3: an unknown event.
    const second = tokenBlock(2n);
    await env.storage.saveBlocks(chain.id, [block(0n), tokenBlock(1n), { ...second, logs: [{ ...second.logs[0]!, ...opened, address: PROXY }], tokenTransfers: [] }, block(3n)]);
    const artifact = parseArtifact({ ...TOKEN_ARTIFACT, abi: [...TOKEN_ABI, ...OPENED] }, 'Token')!;
    await new EvmVerifier(env.adapter, env.storage).verify(TOKEN, [artifact]);
    const events = async (query: string) => (await env.get(`/api/chains/anvil-local/events${query}`)).body;
    const numbers = async (query: string) => ((await events(query))['logs'] as { blockNumber: string }[]).map((log) => Number(log.blockNumber));

    expect(await events('')).toMatchObject({
      logs: [
        { address: BOB, decoded: null, timestamp: 1700000003 },
        { address: PROXY, decoded: { name: 'Opened', args: [{ name: 'id', value: '9' }] } },
        { address: TOKEN, decoded: { name: 'Transfer' } }
      ],
      next: null
    });
    expect((await events(''))['emitters']).toEqual([
      { address: TOKEN, contract: 'Token', events: ['Transfer'] },
      { address: PROXY, contract: null, events: ['Opened'] },
      { address: BOB, contract: null, events: [] }
    ]);
    expect(await numbers(`?address=${TOKEN}`)).toEqual([1]);
    expect(await numbers('?event=Opened')).toEqual([2]);
    expect(await numbers(`?event=Opened&address=${TOKEN}`)).toEqual([]);
    expect(await numbers('?event=Nothing')).toEqual([]);
    expect(await numbers('?limit=2')).toEqual([3, 2]);
    expect(await numbers('?limit=2&before=2-0')).toEqual([1]);
    expect((await env.get('/api/chains/anvil-local/events?address=0x1')).status).toBe(400);
  });

  it('lists the events of all contracts only on chains meant for it', async () => {
    expect((await setup({ chainEvents: false }).get('/api/chains/anvil-local/events')).status).toBe(501);
  });

  it('pages the logs an address emitted, newest first', async () => {
    const { get } = await withBlocks(4);

    const first = await get(`/api/chains/anvil-local/addresses/${BOB}/logs?limit=2`);
    expect(first.body).toMatchObject({
      logs: [{ blockNumber: '3', transactionHash: hashOf(3n, 'e'), decoded: null }, { blockNumber: '2' }],
      next: '2-0'
    });
    const rest = await get(`/api/chains/anvil-local/addresses/${BOB}/logs?limit=2&before=2-0`);
    expect(rest.body).toMatchObject({ logs: [{ blockNumber: '1' }], next: null });
    expect((await get(`/api/chains/anvil-local/addresses/${ALICE}/logs`)).body).toEqual({ logs: [], next: null });
  });

  it('rejects what is not an address', async () => {
    expect((await setup().get('/api/chains/anvil-local/addresses/0x1234')).status).toBe(400);
  });

  it('finds blocks, transactions and addresses', async () => {
    const { get } = await withBlocks(2);
    const search = async (q: string) => (await get(`/api/chains/anvil-local/search?q=${q}`)).body;

    expect(await search('1')).toEqual({ kind: 'block', id: '1' });
    expect(await search(hashOf(1n, 'e'))).toEqual({ kind: 'transaction', id: hashOf(1n, 'e') });
    expect(await search(hashOf(1n, 'b'))).toEqual({ kind: 'block', id: hashOf(1n, 'b') });
    expect(await search(ALICE)).toEqual({ kind: 'address', id: ALICE });
    expect((await get('/api/chains/anvil-local/search?q=nothing')).status).toBe(404);
  });
});

describe('API errors', () => {
  it('answers an unexpected error with JSON on the API and logs it', async () => {
    const { app } = setup();
    app.get('/api/boom', () => {
      throw new Error('boom\nwith details');
    });
    const log = vi.spyOn(console, 'error').mockImplementation(() => {});

    const response = await app.request('/api/boom');
    expect(response.status).toBe(500);
    expect(await response.json()).toEqual({ error: 'Internal error; the server log has the details' });
    expect(log).toHaveBeenCalledWith('GET /api/boom: boom');
    log.mockRestore();
  });

  it('refuses request bodies above 1 MB', async () => {
    const { post } = setup();

    const big = JSON.stringify({ signature: 'name()', args: ['x'.repeat(1024 * 1024)] });
    expect((await post(`/api/chains/anvil-local/addresses/${TOKEN}/read`, big)).status).toBe(413);
  });

  it('logs a failed verification once a minute at most, and shows the contract unverified', async () => {
    const { adapter } = setup();
    const down = { ...adapter, code: async () => Promise.reject(new Error('node down')) };
    const app = createApp({ chains: [down], storage: new MemoryStorage(), live: new LiveHub() });
    const log = vi.spyOn(console, 'error').mockImplementation(() => {});

    for (let i = 0; i < 3; i++) {
      const body = (await (await app.request(`/api/chains/anvil-local/addresses/${TOKEN}`)).json()) as Record<string, unknown>;
      expect(body['contract']).toBeNull();
    }
    expect(log).toHaveBeenCalledTimes(1);
    expect(log.mock.calls[0]![0]).toContain('node down');
    log.mockRestore();
  });
});

describe('API for tokens and contracts', () => {
  async function withTokenBlocks(count: number, options?: Options) {
    const env = setup(options);
    await env.storage.saveBlocks(chain.id, Array.from({ length: count }, (_, i) => tokenBlock(BigInt(i + 1))));
    return env;
  }

  const verify = (env: ReturnType<typeof setup>, address: string, artifact: unknown) =>
    env.upload(address, JSON.stringify(artifact));

  it('verifies a contract against a matching artifact and lists it', async () => {
    const env = await withTokenBlocks(1);

    const result = await verify(env, TOKEN, TOKEN_ARTIFACT);

    expect(result).toEqual({
      status: 200,
      body: { address: TOKEN, match: 'full', name: 'Token', sourcePath: 'src/Token.sol', compiler: '0.8.24', version: expect.stringMatching(/^[0-9a-f]{12}$/) }
    });
    expect((await env.get('/api/chains/anvil-local/contracts')).body).toEqual([{ ...result.body, creation: null }]);
  });

  it('lists the contracts it saw but did not verify, most recently active first, until they are verified', async () => {
    const env = await withTokenBlocks(2);
    await env.storage.saveBlocks(chain.id, [block(3n), block(4n)]);
    const list = async (query = '') => (await env.get(`/api/chains/anvil-local/contracts/unverified${query}`)).body;

    expect(await list()).toEqual({
      contracts: [
        { address: BOB, seenAs: 'events', lastBlock: '4', creation: null },
        { address: TOKEN, seenAs: 'events', lastBlock: '2', creation: null }
      ],
      next: null
    });
    expect(await list('?limit=1')).toMatchObject({ contracts: [{ address: BOB }], next: `4-${BOB}` });
    expect(await list(`?limit=1&before=4-${BOB}`)).toMatchObject({ contracts: [{ address: TOKEN }] });

    await verify(env, TOKEN, TOKEN_ARTIFACT);
    expect(await list()).toEqual({ contracts: [{ address: BOB, seenAs: 'events', lastBlock: '4', creation: null }], next: null });
  });

  it('lists named contracts the stored blocks never showed, and searches events only on chains meant for it', async () => {
    const named = createApp({
      chains: [setup().adapter], storage: new MemoryStorage(), live: new LiveHub(), labels: async () => ({ [TOKEN]: 'Token', [ALICE]: 'Owner' })
    });
    const quiet = await withTokenBlocks(2, { chainEvents: false });

    expect(await (await named.request('/api/chains/anvil-local/contracts/unverified')).json()).toEqual({
      contracts: [{ address: TOKEN, seenAs: 'named', lastBlock: null, creation: null }],
      next: null
    });
    expect((await quiet.get('/api/chains/anvil-local/contracts/unverified')).body).toEqual({ contracts: [], next: null });
  });

  it('accepts an artifact that differs only in the metadata as a partial match', async () => {
    const env = setup();
    const other = { ...TOKEN_ARTIFACT, deployedBytecode: { ...TOKEN_ARTIFACT.deployedBytecode, object: TOKEN_CODE.replace(/1111/, '2222') } };

    expect((await verify(env, TOKEN, other)).body['match']).toBe('partial');
  });

  it('refuses artifacts that do not fit and says why', async () => {
    const env = setup();
    const otherCode = { ...TOKEN_ARTIFACT, deployedBytecode: { object: '0x6080604052fe' } };
    const notJson = await env.upload(TOKEN, '{nope');

    expect(notJson.status).toBe(400);
    expect((await verify(env, TOKEN, { hello: 'world' })).status).toBe(400);
    expect(await verify(env, BOB, TOKEN_ARTIFACT)).toEqual({ status: 422, body: { error: `No contract is deployed at ${BOB}` } });
    expect(await verify(env, TOKEN, otherCode)).toEqual({ status: 422, body: { error: 'The deployed code does not match Token' } });
    expect((await verify(env, '0x12', TOKEN_ARTIFACT)).status).toBe(400);
  });

  it('decodes the call and the logs of a transaction to a verified contract and lists its token transfers', async () => {
    const env = await withTokenBlocks(2);
    await verify(env, TOKEN, TOKEN_ARTIFACT);

    const { body } = await env.get(`/api/chains/anvil-local/transactions/${hashOf(2n, 'f')}`);

    expect(body).toMatchObject({
      contract: { name: 'Token' },
      call: { name: 'transfer', signature: 'transfer(address,uint256)', args: [{ name: 'to', value: BOB }, { name: 'value', value: '2' }] },
      logs: [{ decoded: { name: 'Transfer', args: [{ name: 'from', value: ALICE }, { name: 'to', value: BOB }, { name: 'value', value: '2' }] } }],
      tokenTransfers: [{ token: TOKEN, standard: 'ERC-20', from: ALICE, to: BOB, value: '2' }]
    });
    const list = (await env.get('/api/chains/anvil-local/transactions')).body as unknown as { methodName: string }[];
    expect(list.map((tx) => tx.methodName)).toEqual(['transfer', 'transfer']);
  });

  it('decodes well-known events even without a verified contract', async () => {
    const env = await withTokenBlocks(1);

    const { body } = await env.get(`/api/chains/anvil-local/transactions/${hashOf(1n, 'f')}`);

    expect(body).toMatchObject({ contract: null, call: null, logs: [{ decoded: { name: 'Transfer' } }] });
  });

  it('shows a token with its holders computed from the transfers', async () => {
    const env = await withTokenBlocks(3);

    const { body } = await env.get(`/api/chains/anvil-local/tokens/${TOKEN}`);

    // Alice only sent (no mint in this chain), so only Bob holds a positive balance: 1 + 2 + 3.
    expect(body).toMatchObject({
      standard: 'ERC-20', info: { symbol: 'TOK', decimals: 2 }, holders: [{ holder: BOB, balance: '6' }], holderCount: 1
    });
    expect((await env.get(`/api/chains/anvil-local/tokens/${BOB}`)).status).toBe(404);
  });

  it('decodes the events of a verified contract with its ABI', async () => {
    const env = await withTokenBlocks(2);
    await verify(env, TOKEN, TOKEN_ARTIFACT);

    expect((await env.get(`/api/chains/anvil-local/addresses/${TOKEN}/logs`)).body).toMatchObject({
      logs: [
        { blockNumber: '2', decoded: { signature: 'Transfer(address,address,uint256)', args: [{ value: ALICE }, { value: BOB }, { value: '2' }] } },
        { blockNumber: '1', decoded: { name: 'Transfer' } }
      ],
      next: null
    });
  });

  it('reads the state variables of a verified contract by its storage layout, or says the build has none', async () => {
    const layout = { storage: [{ label: 'supply', slot: '0', offset: 0, type: 't_uint256' }], types: { t_uint256: { encoding: 'inplace', label: 'uint256', numberOfBytes: '32' } } };
    const env = await withTokenBlocks(1, { storageAt: async (_address, slot) => `0x${(slot === 0n ? 1234n : 0n).toString(16).padStart(64, '0')}` });
    await verify(env, TOKEN, TOKEN_ARTIFACT);
    expect((await env.get(`/api/chains/anvil-local/addresses/${TOKEN}/storage`)).body).toEqual({ layout: false, variables: [] });

    const withLayout = await withTokenBlocks(1, { storageAt: async (_address, slot) => `0x${(slot === 0n ? 1234n : 0n).toString(16).padStart(64, '0')}` });
    await verify(withLayout, TOKEN, { ...TOKEN_ARTIFACT, storageLayout: layout });
    expect((await withLayout.get(`/api/chains/anvil-local/addresses/${TOKEN}/storage`)).body).toEqual({
      layout: true, variables: [{ label: 'supply', type: 'uint256', slot: '0', offset: 0, value: '1234', note: null }]
    });
    expect((await withLayout.get(`/api/chains/anvil-local/addresses/${BOB}/storage`)).status).toBe(404);
  });

  it('gives the sources of a verified contract from its build, and says when they are not at hand', async () => {
    const built = { main: 'src/Token.sol', files: [{ path: 'src/Token.sol', content: 'contract Token {}' }], missing: [] };
    const asked: string[] = [];
    const env = await withTokenBlocks(1, { sources: async (id) => (asked.push(id), built) });
    expect((await env.get(`/api/chains/anvil-local/addresses/${TOKEN}/sources`)).status).toBe(404);

    await verify(env, TOKEN, TOKEN_ARTIFACT);
    expect((await env.get(`/api/chains/anvil-local/addresses/${TOKEN}/sources`)).body).toEqual(built);
    expect(asked).toEqual([parseArtifact(TOKEN_ARTIFACT)!.id]);

    const uploaded = await withTokenBlocks(1);
    await verify(uploaded, TOKEN, TOKEN_ARTIFACT);
    const none = await uploaded.get(`/api/chains/anvil-local/addresses/${TOKEN}/sources`);
    expect([none.status, none.body.error]).toEqual([404, expect.stringContaining('not at hand')]);
  });

  it('sums the gas per called function and names it with the ABI', async () => {
    const env = await withTokenBlocks(3);
    expect((await env.get(`/api/chains/anvil-local/addresses/${TOKEN}/gas`)).body).toEqual([
      { selector: '0xa9059cbb', calls: 3, reverted: 0, totalGas: '150000', maxGas: '50000', averageGas: '50000', function: null }
    ]);
    await verify(env, TOKEN, TOKEN_ARTIFACT);

    expect((await env.get(`/api/chains/anvil-local/addresses/${TOKEN}/gas`)).body).toMatchObject([{ function: 'transfer(address,uint256)' }]);
    expect((await env.get(`/api/chains/anvil-local/addresses/${ALICE}/gas`)).body).toEqual([]);
  });

  it('shows what an address holds of each token', async () => {
    const env = await withTokenBlocks(3);

    expect((await env.get(`/api/chains/anvil-local/addresses/${BOB}/token-balances`)).body).toEqual({
      balances: [{ token: TOKEN, standard: 'ERC-20', tokenId: null, balance: '6' }],
      tokens: { [TOKEN]: { address: TOKEN, name: 'Token', symbol: 'TOK', decimals: 2 } }
    });
    // Alice only sent, so she holds nothing.
    expect((await env.get(`/api/chains/anvil-local/addresses/${ALICE}/token-balances`)).body).toEqual({ balances: [], tokens: {} });
  });

  it('pages the token transfers of an address', async () => {
    const env = await withTokenBlocks(3);

    const first = await env.get(`/api/chains/anvil-local/addresses/${BOB}/token-transfers?limit=2`);
    const second = await env.get(`/api/chains/anvil-local/addresses/${BOB}/token-transfers?limit=2&before=${String(first.body['next'])}`);

    const values = (page: typeof first) => (page.body['transfers'] as { value: string }[]).map((t) => t.value);
    expect(values(first)).toEqual(['3', '2']);
    expect(first.body['next']).toBe('2-0-0');
    expect(values(second)).toEqual(['1']);
  });

  it('marks an address as verified contract and as token', async () => {
    const env = await withTokenBlocks(1);
    await verify(env, TOKEN, TOKEN_ARTIFACT);

    const { body } = await env.get(`/api/chains/anvil-local/addresses/${TOKEN}`);

    expect(body).toMatchObject({ contract: { name: 'Token', match: 'full' }, tokenStandard: 'ERC-20' });
  });

  it('shows which contract created a contract and lists the creating transaction', async () => {
    const env = setup();
    const factory = `0x${'e'.repeat(40)}`;
    const created = tokenBlock(1n);
    const tx = { ...created.transactions[0]!, to: factory, input: '0x12345678' };
    await env.storage.saveBlocks(chain.id, [{
      ...created,
      transactions: [tx],
      logs: [],
      tokenTransfers: [],
      contractCreations: [{ chainId: chain.id, address: TOKEN, blockNumber: 1n, transactionHash: tx.hash, creator: factory, direct: false }]
    }]);

    const { body } = await env.get(`/api/chains/anvil-local/addresses/${TOKEN}`);

    expect(body['creation']).toEqual({ chainId: chain.id, address: TOKEN, blockNumber: '1', transactionHash: tx.hash, creator: factory, direct: false });
    expect((body['transactions'] as { hash: string }[]).map((t) => t.hash)).toEqual([tx.hash]);
    // The verifier finds it among the created contracts, without anyone opening its page.
    await env.storage.saveArtifacts([parseArtifact(TOKEN_ARTIFACT)!]);
    expect(await new EvmVerifier(env.adapter, env.storage).verifyCreatedContracts()).toBe(1);
    expect((await env.get(`/api/chains/anvil-local/addresses/${TOKEN}`)).body['contract']).toMatchObject({ name: 'Token', match: 'full' });
  });

  it('explains reverts in the call tree, custom errors of verified contracts included', async () => {
    const custom = encodeErrorResult({ abi: TOKEN_ABI, errorName: 'NotEnough', args: [1n, 5n] });
    const trace: EvmCallFrame = {
      type: 'CALL', from: ALICE, to: BOB, value: 0n, gasUsed: 30000n, input: '0x12345678', output: custom,
      error: 'execution reverted',
      calls: [{
        type: 'CALL', from: BOB, to: TOKEN, value: 0n, gasUsed: 3000n, output: custom, error: 'execution reverted', calls: [],
        input: encodeFunctionData({ abi: TOKEN_ABI, functionName: 'transfer', args: [ALICE as `0x${string}`, 5n] })
      }]
    };
    const env = setup({ trace });
    await verify(env, TOKEN, TOKEN_ARTIFACT);

    const { body } = await env.get(`/api/chains/anvil-local/transactions/${hashOf(1n, 'f')}/trace`);

    expect(body).toMatchObject({
      trace: {
        contract: null,
        revert: { name: 'NotEnough', args: [{ name: 'available', value: '1' }, { name: 'wanted', value: '5' }] },
        calls: [{ contract: 'Token', call: { name: 'transfer' }, revert: { name: 'NotEnough' } }]
      }
    });
  });

  it('points from called functions and failed frames to their source lines', async () => {
    const custom = encodeErrorResult({ abi: TOKEN_ABI, errorName: 'NotEnough', args: [1n, 5n] });
    const transfer = encodeFunctionData({ abi: TOKEN_ABI, functionName: 'transfer', args: [ALICE as `0x${string}`, 5n] });
    const inner: EvmCallFrame = { type: 'CALL', from: BOB, to: TOKEN, value: 0n, gasUsed: 3000n, input: transfer, output: custom, error: 'execution reverted', calls: [] };
    const trace: EvmCallFrame = { ...inner, from: ALICE, to: BOB, input: '0x12345678', calls: [inner] };
    const line = (n: number) => ({ path: 'src/Token.sol', line: n });
    const lines = {
      ofFunction: (_selector: string, name: string) => (name === 'transfer' ? line(7) : null),
      lastLineOf: (steps: readonly EvmStep[]) => (steps.length > 0 ? line(9) : null)
    } as unknown as SourceLines;
    const asked: string[] = [];
    const steps = async (hash: string) => (asked.push(hash), [{ pc: 0, op: 'CALL', depth: 1 }, { pc: 0, op: 'REVERT', depth: 2 }, { pc: 1, op: 'REVERT', depth: 1 }]);
    const env = setup({ trace, steps, sourceLines: async () => lines });
    await verify(env, TOKEN, TOKEN_ARTIFACT);

    const { body } = await env.get(`/api/chains/anvil-local/transactions/${hashOf(1n, 'f')}/trace`);

    expect(body).toMatchObject({ trace: { source: null, revertSource: null, calls: [{ source: line(7), revertSource: line(9) }] } });
    expect(asked).toEqual([hashOf(1n, 'f')]);
    const functions = (await env.get(`/api/chains/anvil-local/addresses/${TOKEN}/functions`)).body as unknown as { writes: { name: string; source: unknown }[] };
    expect(functions.writes.find((fn) => fn.name === 'transfer')?.source).toEqual(line(7));
  });

  it('decodes require messages without any ABI and answers 501 without traces', async () => {
    const reason = encodeErrorResult({ abi: parseAbi(['error Error(string)']), errorName: 'Error', args: ['only the minter'] });
    const trace: EvmCallFrame = {
      type: 'CALL', from: ALICE, to: BOB, value: 0n, gasUsed: 1n, input: '0x', output: reason, error: 'execution reverted', calls: []
    };
    const hash = hashOf(1n, 'f');

    const { body } = await setup({ trace }).get(`/api/chains/anvil-local/transactions/${hash}/trace`);

    expect(body).toMatchObject({ trace: { revert: { name: 'Error', args: [{ value: 'only the minter' }] } } });
    expect((await setup({ traces: false }).get(`/api/chains/anvil-local/transactions/${hash}/trace`)).status).toBe(501);
    expect((await setup().get(`/api/chains/anvil-local/transactions/${hash}/trace`)).status).toBe(404);
  });

  describe('reading contracts', () => {
    /** The token answers balanceOf with 42 for Bob and reverts with NotEnough for Alice. */
    const tokenCall = async ({ to, data }: CallRequest): Promise<CallResult> => {
      if (to !== TOKEN) return { success: true, output: '0x', error: null };
      const { functionName, args } = decodeFunctionData({ abi: TOKEN_ABI, data: data as `0x${string}` });
      if (functionName === 'name') return { success: true, output: encodeAbiParameters([{ type: 'string' }], ['Token']), error: null };
      if (functionName === 'balanceOf' && args[0].toLowerCase() === BOB) {
        return { success: true, output: encodeAbiParameters([{ type: 'uint256' }], [42n]), error: null };
      }
      const output = encodeErrorResult({ abi: TOKEN_ABI, errorName: 'NotEnough', args: [0n, 1n] });
      return { success: false, output, error: 'execution reverted' };
    };
    const read = (env: ReturnType<typeof setup>, body: unknown) =>
      env.post(`/api/chains/anvil-local/addresses/${TOKEN}/read`, JSON.stringify(body));

    it('lists the functions of a verified contract, split into reading and writing ones', async () => {
      const env = await withTokenBlocks(1);
      expect((await env.get(`/api/chains/anvil-local/addresses/${TOKEN}/functions`)).status).toBe(404);
      await verify(env, TOKEN, TOKEN_ARTIFACT);

      const { body } = await env.get(`/api/chains/anvil-local/addresses/${TOKEN}/functions`);

      expect(body).toEqual({
        reads: [
          {
            name: 'balanceOf', signature: 'balanceOf(address)', stateMutability: 'view',
            inputs: [{ name: 'owner', type: 'address' }], outputs: [{ name: 'out0', type: 'uint256' }], source: null
          },
          { name: 'name', signature: 'name()', stateMutability: 'view', inputs: [], outputs: [{ name: 'out0', type: 'string' }], source: null }
        ],
        writes: [
          {
            name: 'transfer', signature: 'transfer(address,uint256)', stateMutability: 'nonpayable',
            inputs: [{ name: 'to', type: 'address' }, { name: 'value', type: 'uint256' }], outputs: [{ name: 'out0', type: 'bool' }], source: null
          }
        ]
      });
    });

    it('calls a reading function with the typed arguments and decodes the answer', async () => {
      const env = await withTokenBlocks(1, { call: tokenCall });
      await verify(env, TOKEN, TOKEN_ARTIFACT);

      expect(await read(env, { signature: 'balanceOf(address)', args: [BOB.toUpperCase().replace('0X', '0x')] })).toEqual({
        status: 200,
        body: { outputs: [{ name: 'out0', type: 'uint256', value: '42' }] }
      });
      expect((await read(env, { signature: 'name()', args: [] })).body).toEqual({ outputs: [{ name: 'out0', type: 'string', value: 'Token' }] });
    });

    it('explains a revert with the custom error of the contract', async () => {
      const env = await withTokenBlocks(1, { call: tokenCall });
      await verify(env, TOKEN, TOKEN_ARTIFACT);

      const { status, body } = await read(env, { signature: 'balanceOf(address)', args: [ALICE] });

      expect(status).toBe(422);
      expect(body).toMatchObject({ error: 'execution reverted', revert: { name: 'NotEnough', args: [{ value: '0' }, { value: '1' }] } });
    });

    it('refuses what it cannot call and says why', async () => {
      const env = await withTokenBlocks(1, { call: tokenCall });
      await verify(env, TOKEN, TOKEN_ARTIFACT);

      expect(await read(env, { signature: 'balanceOf(address)', args: ['0x12'] })).toEqual({
        status: 400, body: { error: 'owner: expected an address (0x and 40 hex digits)' }
      });
      expect(await read(env, { signature: 'transfer(address,uint256)', args: [BOB, '1'] })).toEqual({
        status: 400, body: { error: 'transfer(address,uint256) changes state; it cannot be read' }
      });
      expect((await read(env, { signature: 'burn()', args: [] })).body).toEqual({ error: 'The contract has no function burn()' });
      expect((await read(env, { signature: 'name()' })).status).toBe(400);
      expect((await env.post(`/api/chains/anvil-local/addresses/${BOB}/read`, JSON.stringify({ signature: 'name()', args: [] }))).status).toBe(404);
    });
  });
});

describe('API for the dev controls', () => {
  /** A dev chain in memory: blocks with times, snapshots, balances, sent transactions. */
  function devChain() {
    let blocks = [{ hash: '0xg', timestamp: 1000 }];
    let snapshots: (typeof blocks)[] = [];
    const balances = new Map<string, bigint>();
    const sent: DevTransaction[] = [];
    const dev: DevControls = {
      latest: async () => ({ number: BigInt(blocks.length - 1), hash: blocks.at(-1)!.hash, timestamp: blocks.at(-1)!.timestamp }),
      mine: async (count) => {
        for (let i = 0; i < count; i++) blocks = [...blocks, { hash: `0xm${blocks.length}`, timestamp: blocks.at(-1)!.timestamp + 1 }];
      },
      setTime: async (timestamp) => {
        blocks = [...blocks, { hash: `0xt${blocks.length}-${timestamp}`, timestamp }];
      },
      snapshot: async () => {
        snapshots = [...snapshots, blocks];
        return `0x${snapshots.length - 1}`;
      },
      revert: async (id) => {
        const index = Number(id);
        if (!snapshots[index]) return false;
        blocks = snapshots[index]!;
        snapshots = snapshots.slice(0, index);
        return true;
      },
      setBalance: async (address, wei) => {
        balances.set(address, wei);
      },
      accounts: async () => [ALICE],
      send: async (transaction) => {
        sent.push(transaction);
        return '0xSENT';
      }
    };
    const block = async (number: bigint) => {
      const found = blocks[Number(number)];
      return found ? { chainId: chain.id, number, hash: found.hash, parentHash: '0x', timestamp: found.timestamp, transactionCount: 0 } : null;
    };
    return { dev, block, balances, sent };
  }
  const TOKEN_HEADER = { 'x-hearth-dev-token': 'letmein' };

  it('shows the latest block and time, and whether changing is enabled', async () => {
    const { dev, block } = devChain();
    expect((await setup().get('/api/chains/anvil-local/dev')).status).toBe(501);
    expect((await setup({ dev, block, readOnly: true }).get('/api/chains/anvil-local/dev')).body).toEqual({
      enabled: false, snapshots: true, maxWaypoints: 10, latest: { number: '0', hash: '0xg', timestamp: 1000 }, waypoints: []
    });
    expect((await setup({ dev, block, devToken: 'letmein' }).get('/api/chains/anvil-local/dev')).body).toMatchObject({ enabled: true });
  });

  it('changes nothing without the right token', async () => {
    const { dev, block } = devChain();
    const off = setup({ dev, block, readOnly: true });
    const on = setup({ dev, block, devToken: 'letmein' });

    expect(await off.post('/api/chains/anvil-local/dev/mine', '{}', TOKEN_HEADER)).toEqual({
      status: 403, body: { error: 'Changes are off: this Hearth runs read-only' }
    });
    expect((await on.post('/api/chains/anvil-local/dev/mine', '{}')).status).toBe(403);
    expect((await on.post('/api/chains/anvil-local/dev/mine', '{}', { 'x-hearth-dev-token': 'letmeim' })).status).toBe(403);
    expect((await on.get('/api/chains/anvil-local/dev')).body).toMatchObject({ latest: { number: '0' } });
  });

  it('jumps forwards and backwards in time and goes back to the state before a jump', async () => {
    const { dev, block } = devChain();
    const { get, post } = setup({ dev, block, devToken: 'letmein' });
    const time = (body: unknown) => post('/api/chains/anvil-local/dev/time', JSON.stringify(body), TOKEN_HEADER);

    expect((await time({ by: 30 * 86400 })).body).toMatchObject({
      waypoint: { id: '0x0', block: '0', timestamp: 1000, target: 1000 + 30 * 86400 },
      latest: { number: '1', timestamp: 1000 + 30 * 86400 }
    });
    expect((await time({ to: 500 })).body).toMatchObject({ latest: { number: '2', timestamp: 500 } });
    expect((await get('/api/chains/anvil-local/dev')).body).toMatchObject({ waypoints: [{ id: '0x0' }, { id: '0x1', timestamp: 1000 + 30 * 86400 }] });

    expect((await post('/api/chains/anvil-local/dev/back', JSON.stringify({ id: '0x0' }), TOKEN_HEADER)).body).toEqual({
      latest: { number: '0', hash: '0xg', timestamp: 1000 }
    });
    expect((await get('/api/chains/anvil-local/dev')).body).toMatchObject({ waypoints: [] });
    expect((await post('/api/chains/anvil-local/dev/back', JSON.stringify({ id: '0x1' }), TOKEN_HEADER)).status).toBe(404);
    expect((await time({ by: 'soon' })).status).toBe(400);
    expect((await time({ by: -5000 })).status).toBe(400);
  });

  it('refuses a jump when the waypoints are used up and tells how many it keeps', async () => {
    const { dev, block } = devChain();
    const { get, post } = setup({ dev, block, devToken: 'letmein' });
    const jump = () => post('/api/chains/anvil-local/dev/time', JSON.stringify({ by: 60 }), TOKEN_HEADER);

    for (let i = 0; i < 10; i++) expect((await jump()).status).toBe(200);
    const refused = await jump();
    expect(refused.status).toBe(409);
    expect(refused.body['error']).toContain('go back to one first');
    expect((await get('/api/chains/anvil-local/dev')).body).toMatchObject({ maxWaypoints: 10 });
  });

  it('jumps without saving the state when snapshots are off', async () => {
    const { dev, block } = devChain();
    const { get, post } = setup({ dev, block, devToken: 'letmein', devSnapshots: false });

    expect((await post('/api/chains/anvil-local/dev/time', JSON.stringify({ by: 60 }), TOKEN_HEADER)).body).toMatchObject({
      waypoint: null, latest: { timestamp: 1060 }
    });
    expect((await get('/api/chains/anvil-local/dev')).body).toMatchObject({ snapshots: false, waypoints: [] });
  });

  it('mines blocks, sets balances and lists the accounts', async () => {
    const { dev, block, balances } = devChain();
    const { get, post } = setup({ dev, block, devToken: 'letmein' });

    expect((await post('/api/chains/anvil-local/dev/mine', JSON.stringify({ blocks: 3 }), TOKEN_HEADER)).body).toMatchObject({ latest: { number: '3' } });
    expect((await post('/api/chains/anvil-local/dev/mine', JSON.stringify({ blocks: 0 }), TOKEN_HEADER)).status).toBe(400);
    expect((await post('/api/chains/anvil-local/dev/mine', JSON.stringify({ blocks: 21 }), TOKEN_HEADER)).status).toBe(400);
    expect((await post('/api/chains/anvil-local/dev/balance', JSON.stringify({ address: BOB, wei: '1000' }), TOKEN_HEADER)).status).toBe(200);
    expect(balances.get(BOB)).toBe(1000n);
    expect((await post('/api/chains/anvil-local/dev/balance', JSON.stringify({ address: BOB, wei: '1.5' }), TOKEN_HEADER)).status).toBe(400);
    expect((await get('/api/chains/anvil-local/dev/accounts')).body).toEqual({ accounts: [ALICE] });
  });

  it('sends a writing call after trying it, from an account or any address, and refuses one that would revert', async () => {
    const { dev, block, sent } = devChain();
    // Bob holds tokens, Alice does not: her transfer reverts with NotEnough.
    const call = async ({ from }: CallRequest): Promise<CallResult> =>
      from === BOB
        ? { success: true, output: encodeAbiParameters([{ type: 'bool' }], [true]), error: null }
        : { success: false, output: encodeErrorResult({ abi: TOKEN_ABI, errorName: 'NotEnough', args: [0n, 5n] }), error: 'execution reverted' };
    const env = setup({ dev, block, devToken: 'letmein', call });
    await env.storage.saveBlocks(chain.id, [tokenBlock(1n)]);
    await env.upload(TOKEN, JSON.stringify(TOKEN_ARTIFACT));
    const write = (body: unknown, headers: Record<string, string> = TOKEN_HEADER) => env.post(`/api/chains/anvil-local/addresses/${TOKEN}/write`, JSON.stringify(body), headers);
    const transfer = { signature: 'transfer(address,uint256)', args: [ALICE, '5'] };

    expect(await write({ ...transfer, from: BOB })).toEqual({ status: 200, body: { hash: '0xsent' } });
    expect(sent).toEqual([{ from: BOB, to: TOKEN, data: encodeFunctionData({ abi: TOKEN_ABI, functionName: 'transfer', args: [ALICE as `0x${string}`, 5n] }) }]);

    const reverted = await write({ ...transfer, from: ALICE });
    expect(reverted.status).toBe(422);
    expect(reverted.body).toMatchObject({ revert: { name: 'NotEnough' } });
    expect(sent).toHaveLength(1);

    expect((await write({ ...transfer, from: BOB }, {})).status).toBe(403);
    expect((await write({ signature: 'name()', args: [], from: BOB })).body).toEqual({ error: 'name() only reads; use read' });
    expect((await write({ ...transfer, from: BOB, value: '1' })).body).toEqual({ error: 'transfer(address,uint256) takes no ether' });
    expect((await write({ ...transfer, from: 'me' })).status).toBe(400);
  });

  it('reads and tries calls at another time, without a token and without sending', async () => {
    const seen: CallRequest[] = [];
    const frame = { type: 'CALL', from: BOB, to: TOKEN, value: 0n, gasUsed: 30000n, input: '0x', error: null, calls: [] };
    const env = setup({
      call: async (request) => {
        seen.push(request);
        return { success: true, output: encodeAbiParameters([{ type: 'uint256' }], [7n]), error: null };
      },
      traceCall: async (request) => {
        seen.push(request);
        return request.from === ALICE
          ? { ...frame, error: 'execution reverted', output: encodeErrorResult({ abi: TOKEN_ABI, errorName: 'NotEnough', args: [1n, 5n] }) }
          : { ...frame, output: encodeAbiParameters([{ type: 'bool' }], [true]) };
      }
    });
    await env.storage.saveBlocks(chain.id, [tokenBlock(1n)]);
    await env.upload(TOKEN, JSON.stringify(TOKEN_ARTIFACT));
    const base = `/api/chains/anvil-local/addresses/${TOKEN}`;
    const balance = { signature: 'balanceOf(address)', args: [ALICE] };
    const transfer = { signature: 'transfer(address,uint256)', args: [ALICE, '5'] };
    const testRun = (body: unknown) => env.post(`${base}/test-run`, JSON.stringify(body));

    expect((await env.post(`${base}/read`, JSON.stringify({ ...balance, timestamp: 2000000000 }))).body).toMatchObject({ outputs: [{ value: '7' }] });
    expect(await testRun({ ...transfer, from: BOB, timestamp: 2000000000 })).toMatchObject({
      status: 200, body: { success: true, outputs: [{ value: true }], trace: { contract: 'Token' } }
    });
    expect((await testRun({ ...transfer, from: ALICE })).body).toMatchObject({ success: false, outputs: [], trace: { revert: { name: 'NotEnough' } } });
    expect(seen.map((request) => request.timestamp)).toEqual([2000000000, 2000000000, undefined]);

    for (const timestamp of ['2000000000', 1.5, 0, -1, 1e15]) expect((await testRun({ ...transfer, from: BOB, timestamp })).status).toBe(400);
    expect((await testRun({ signature: 'name()', args: [], from: BOB })).body).toEqual({ error: 'name() only reads; use read' });
  });

  it('says so when the node would ignore the time, instead of answering as of now', async () => {
    const env = setup({ callsAtOtherTimes: false });
    await env.storage.saveBlocks(chain.id, [tokenBlock(1n)]);
    await env.upload(TOKEN, JSON.stringify(TOKEN_ARTIFACT));

    const answer = await env.post(`/api/chains/anvil-local/addresses/${TOKEN}/read`, JSON.stringify({ signature: 'name()', args: [], timestamp: 2000000000 }));

    expect(answer).toEqual({ status: 501, body: { error: 'The node of Anvil anvil-local cannot run calls at another time' } });
  });
  it('logs every change with the name given at the login and the address, never the password', async () => {
    const { dev, block } = devChain();
    const changes: string[] = [];
    const env = setup({ dev, block, devToken: 'letmein', onChange: (change) => changes.push(change) });
    const login = (user: string) => ({ ...TOKEN_HEADER, authorization: `Basic ${Buffer.from(`${user}:secret`).toString('base64')}` });

    await env.post('/api/chains/anvil-local/dev/mine', '{"blocks":2}', login('mallory'));
    await env.post('/api/chains/anvil-local/dev/mine', '{}', login('eve\nChange forged'));
    await env.post('/api/chains/anvil-local/dev/mine', '{}', { 'x-hearth-dev-token': 'wrong' });

    expect(changes).toEqual(['2 block(s) mined, by mallory at an unknown address', '1 block(s) mined, by eve?Change forged at an unknown address']);
    expect(changes.join()).not.toContain('secret');
  });
});

describe('API safety', () => {
  const UPLOAD = `/api/chains/anvil-local/contracts/${TOKEN}/verification`;
  const WITH_TOKEN = { 'x-hearth-dev-token': TEST_TOKEN };

  it('takes changes only as JSON and only from its own page', async () => {
    const env = setup();
    const asText = await env.app.request(UPLOAD, { method: 'POST', body: '{}', headers: { 'content-type': 'text/plain', ...WITH_TOKEN } });

    expect(asText.status).toBe(415);
    expect((await env.post(UPLOAD, '{}', { ...WITH_TOKEN, host: 'localhost:7777', origin: 'https://elsewhere.example' })).status).toBe(403);
    expect((await env.post(UPLOAD, '{}', { ...WITH_TOKEN, 'sec-fetch-site': 'cross-site' })).status).toBe(403);
    // Past the guard: the body is just no artifact.
    expect((await env.post(UPLOAD, '{}', { ...WITH_TOKEN, host: 'localhost:7777', origin: 'http://localhost:7777' })).status).toBe(400);
  });

  it('takes uploads only with the token, and none when read-only', async () => {
    const artifact = JSON.stringify(TOKEN_ARTIFACT);

    expect(await setup().post(UPLOAD, artifact)).toEqual({ status: 403, body: { error: 'Wrong or missing dev token' } });
    expect(await setup({ readOnly: true }).upload(TOKEN, artifact)).toEqual({ status: 403, body: { error: 'Changes are off: this Hearth runs read-only' } });
  });

  it('lets an upload only improve a verification', async () => {
    const partial = (name: string) => ({
      ...TOKEN_ARTIFACT,
      deployedBytecode: { ...TOKEN_ARTIFACT.deployedBytecode, object: TOKEN_CODE.replace(/1111/, '2222') },
      metadata: { ...TOKEN_ARTIFACT.metadata, settings: { compilationTarget: { [`src/${name}.sol`]: name } } }
    });
    const full = setup();
    await full.upload(TOKEN, JSON.stringify(TOKEN_ARTIFACT));
    expect((await full.upload(TOKEN, JSON.stringify(partial('Fake')))).body).toMatchObject({ name: 'Token', match: 'full' });

    const first = setup();
    await first.upload(TOKEN, JSON.stringify(partial('Early')));
    expect((await first.upload(TOKEN, JSON.stringify(partial('Other')))).body).toMatchObject({ name: 'Early', match: 'partial' });
    expect((await first.upload(TOKEN, JSON.stringify(TOKEN_ARTIFACT))).body).toMatchObject({ name: 'Token', match: 'full' });
  });

  it('answers only to the host names it was given', async () => {
    const env = setup({ hostnames: ['localhost', '127.0.0.1', '[::1]'] });
    const ask = (host: string) => env.app.request('/api/health', { headers: { host } });

    expect((await ask('localhost:7777')).status).toBe(200);
    expect((await ask('[::1]:7777')).status).toBe(200);
    expect((await ask('rebound.example:7777')).status).toBe(403);
    expect((await setup().app.request('/api/health', { headers: { host: 'rebound.example' } })).status).toBe(200);
  });

  it('sends the security headers, without HSTS', async () => {
    const { headers } = await setup().app.request('/api/health');

    expect(headers.get('content-security-policy')).toContain("default-src 'self'");
    expect(headers.get('content-security-policy')).toContain("frame-ancestors 'none'");
    expect(headers.get('x-frame-options')).toBe('DENY');
    expect(headers.get('x-content-type-options')).toBe('nosniff');
    expect(headers.get('permissions-policy')).toContain('camera=()');
    expect(headers.get('strict-transport-security')).toBeNull();
  });

  it('asks for opcode steps only for runs within the trace gas', async () => {
    const custom = encodeErrorResult({ abi: TOKEN_ABI, errorName: 'NotEnough', args: [1n, 5n] });
    const trace: EvmCallFrame = { type: 'CALL', from: ALICE, to: TOKEN, value: 0n, gasUsed: 3000n, input: '0x', output: custom, error: 'execution reverted', calls: [] };
    const asked: string[] = [];
    const steps = async (hash: string) => (asked.push(hash), []);
    const path = `/api/chains/anvil-local/transactions/${hashOf(1n, 'f')}/trace`;

    await setup({ trace, steps, traceGas: 2999n }).get(path);
    expect(asked).toEqual([]);
    await setup({ trace, steps, traceGas: 3000n }).get(path);
    expect(asked).toEqual([hashOf(1n, 'f')]);
  });
});
