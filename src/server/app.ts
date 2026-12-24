import { Hono, type Context } from 'hono';
import type { DevControls, DevTransaction } from '../core/index.ts';
import { toFunctionSelector, type Abi, type AbiFunction } from 'viem';
import { basicAuth } from 'hono/basic-auth';
import { bodyLimit } from 'hono/body-limit';
import { except } from 'hono/combine';
import { HTTPException } from 'hono/http-exception';
import { secureHeaders } from 'hono/secure-headers';
import { getConnInfo } from '@hono/node-server/conninfo';
import { streamSSE } from 'hono/streaming';
import type {
  ChainAdapter,
  ContractPosition,
  EvmArtifact,
  EvmCallFrame,
  EvmLog,
  EvmSources,
  EvmStep,
  EvmTransaction,
  EvmVerifiedContract,
  LogPosition,
  Storage,
  TransactionPosition,
  TransferPosition
} from '../core/index.ts';
import { ArgumentError, contractFunctions, decodeResult, encodeCall, findFunction, type ContractFunction } from '../families/evm/contract-io.ts';
import { decodeCall, decodeLog, decodeRevert, eventsByTopic, signatureOf } from '../families/evm/decode.ts';
import { stepsByFrame, type SourceLines } from '../families/evm/source-lines.ts';
import { readStorage } from '../families/evm/storage-layout.ts';
import { parseArtifact } from '../families/evm/verification.ts';
import { EvmVerifier } from '../families/evm/verifier.ts';
import { hostnameOf } from './access.ts';
import type { LiveHub } from './live.ts';
import { LOGIN_LIMIT, LOGIN_WINDOW_MS, LoginAttempts } from './login-attempts.ts';
import { MAX_WAYPOINTS, TimeTravel, WaypointsFull, tokenMatches } from './time-travel.ts';

export interface AppDeps {
  readonly chains: readonly ChainAdapter[];
  readonly storage: Storage;
  readonly live: LiveHub;
  /** Names for addresses of a chain, e.g. from a deployment's output; none when left out. */
  readonly labels?: (chainId: string) => Promise<Readonly<Record<string, string>>>;
  /** The sources of an artifact, from the build it came from; null when they are not at hand. None when left out. */
  readonly sources?: (artifactId: string) => Promise<EvmSources | null>;
  /** The source lines of an artifact's deployed code, for links from functions and reverts to the code; none when left out. */
  readonly sourceLines?: (artifact: EvmArtifact) => Promise<SourceLines | null>;
  /** Asked by the browser for page, API and live updates (HTTP Basic Auth, any user name); nothing is asked when left out. */
  readonly password?: string | null;
  /**
   * Token for every change (header `x-hearth-dev-token`): dev controls, writing functions, artifact uploads.
   * Without one Hearth is read-only.
   */
  readonly devToken?: string;
  /** Whether a time jump saves the chain's state first, to go back to; on unless set to false. */
  readonly devSnapshots?: boolean;
  /** The host names Hearth answers to (see `Access.hostnames`); any when left out or null. */
  readonly hostnames?: readonly string[] | null;
  /**
   * Opcode steps, for the line a call stopped at, only for runs that used at most this much gas. Nodes send every step
   * at once and ignore step limits; a step costs at least one gas, so this bounds the answer. One million by default.
   */
  readonly traceGas?: bigint;
  /** Told of every change that went through, with who sent it; for the log. */
  readonly onChange?: (change: string) => void;
}

const ADDRESS = /^0x[0-9a-f]{40}$/;
const HASH = /^0x[0-9a-f]{64}$/;
const NUMBER = /^\d+$/;

/** Arguments of a contract call; generous for arrays and long strings, small enough to refuse floods. */
const MAX_CALL_BYTES = 256 * 1024;

/** Artifacts are a few hundred kilobytes; ten megabytes leave room for large contracts. */
const MAX_ARTIFACT_BYTES = 10 * 1024 * 1024;
/** Every other request body: calls, test runs, dev controls. */
const MAX_BODY_BYTES = 1024 * 1024;

/** Blocks mined per request. Anvil keeps the state of recent blocks in memory; thousands at once can exhaust it. */
const MAX_MINED_BLOCKS = 20;

/** See `AppDeps.traceGas`: about 250 000 steps for typical code, a million at most. */
export const TRACE_GAS = 1_000_000n;

/** Methods that change something; Hearth takes them only as JSON and only from its own page. */
const CHANGING = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);

const READ_ONLY = 'Changes are off: this Hearth runs read-only';

/** Addresses of this machine as a connection reports them. */
const LOOPBACK = new Set(['127.0.0.1', '::1', '::ffff:127.0.0.1']);

/**
 * The address a request came from. Behind a proxy on this machine (e.g. nginx for HTTPS) the one the proxy names in
 * `X-Forwarded-For`, its last entry; from anywhere else that header could be made up, so it counts only from loopback.
 */
function clientOf(c: Context): string {
  let address = '';
  try {
    address = getConnInfo(c).remote.address ?? '';
  } catch {
    // Not served by Node, e.g. in tests.
  }
  const forwarded = c.req.header('x-forwarded-for')?.split(',').at(-1)?.trim();
  if (forwarded && LOOPBACK.has(address)) return forwarded.replace(/[^0-9a-fA-F.:]/g, '?').slice(0, 45);
  return address || 'an unknown address';
}

/**
 * Who sent a request, as far as Hearth can tell: the user name given at the login, which may be any name and so marks
 * a person without accounts, and the address the request came from. Never the password.
 */
function senderOf(c: Context): string {
  const address = clientOf(c);
  const auth = c.req.header('authorization');
  const user = auth?.startsWith('Basic ') ? Buffer.from(auth.slice(6), 'base64').toString('utf8').split(':')[0] : '';
  // Control characters could fake further lines in the log.
  const name = user.replace(/\p{C}/gu, '?').slice(0, 40);
  return name ? `${name} at ${address}` : address;
}

/** Whether an `Origin` header names the host the request went to. */
function sameHost(origin: string, host: string | undefined): boolean {
  try {
    return new URL(origin).host === host?.toLowerCase();
  } catch {
    return false;
  }
}

/**
 * The page's rules for the browser. Scripts, styles, fonts and requests only from Hearth itself; no framing by other pages
 * (the control panel must not be clicked through a disguise). No HSTS: it would bind every port of the host to HTTPS,
 * other services on the same machine included.
 */
const SECURE_HEADERS = secureHeaders({
  contentSecurityPolicy: {
    defaultSrc: ["'self'"],
    scriptSrc: ["'self'"],
    styleSrc: ["'self'"],
    imgSrc: ["'self'", 'data:'],
    fontSrc: ["'self'"],
    connectSrc: ["'self'"],
    objectSrc: ["'none'"],
    baseUri: ["'self'"],
    formAction: ["'self'"],
    frameAncestors: ["'none'"]
  },
  strictTransportSecurity: false,
  xFrameOptions: 'DENY',
  // Nothing on the page needs them.
  permissionsPolicy: { camera: false, microphone: false, geolocation: false, payment: false, usb: false }
});

/** The end of the year 9999; later dates cannot be shown. */
const MAX_TIMESTAMP = 253402300799;

/** JSON has no bigint; numbers such as block numbers and wei amounts travel as decimal strings. */
function plain(data: unknown): unknown {
  return JSON.parse(JSON.stringify(data, (_key, value: unknown) => (typeof value === 'bigint' ? value.toString() : value)));
}

function limitOf(c: Context, fallback: number): number {
  return Math.min(Math.max(Number(c.req.query('limit') ?? fallback) || fallback, 1), 100);
}

/** `before=<block>-<index>`: where the previous page of transactions ended. */
function transactionPosition(value: string | undefined): TransactionPosition | undefined {
  const match = value?.match(/^(\d+)-(\d+)$/);
  return match ? { blockNumber: BigInt(match[1]), index: Number(match[2]) } : undefined;
}

/** `before=<block>-<log>`: where the previous page of logs ended. */
function logPosition(value: string | undefined): LogPosition | undefined {
  const match = value?.match(/^(\d+)-(\d+)$/);
  return match ? { blockNumber: BigInt(match[1]), index: Number(match[2]) } : undefined;
}

/** `before=<block>-<log>-<batch>`: where the previous page of token transfers ended. */
function transferPosition(value: string | undefined): TransferPosition | undefined {
  const match = value?.match(/^(\d+)-(\d+)-(\d+)$/);
  return match ? { blockNumber: BigInt(match[1]), logIndex: Number(match[2]), batchIndex: Number(match[3]) } : undefined;
}

/** `<block>-<address>` of the last contract of the previous page. */
function contractPosition(value: string | undefined): ContractPosition | undefined {
  const match = value?.match(/^(\d+)-(0x[0-9a-f]{40})$/);
  return match ? { lastBlock: BigInt(match[1]), address: match[2] } : undefined;
}

/**
 * What the API tells about a verified contract; the ABI stays on the server. The version is the code's hash from
 * the artifact id: two builds of a contract with the same name differ in it.
 */
function contractSummary(contract: EvmVerifiedContract | null) {
  if (!contract) return null;
  const { artifact } = contract;
  return {
    address: contract.address,
    match: contract.match,
    name: artifact.name,
    sourcePath: artifact.sourcePath,
    compiler: artifact.compiler,
    version: artifact.id.split(':').at(-1) ?? ''
  };
}

/** The JSON body, or undefined when it is none. */
async function jsonBody(c: Context): Promise<unknown> {
  try {
    return await c.req.json();
  } catch {
    return undefined;
  }
}

/** `{ signature, args }` as a form sends it, or null when the body has another shape. */
function callBody(body: unknown): { signature: string; args: unknown[] } | null {
  const { signature, args } = (body ?? {}) as { signature?: unknown; args?: unknown };
  return typeof signature === 'string' && Array.isArray(args) ? { signature, args } : null;
}

/** A checked call of a writing function, ready to run or to send. */
interface WritingCall {
  readonly abi: readonly unknown[];
  readonly fn: AbiFunction;
  readonly transaction: DevTransaction;
}

const reads = (mutability: string) => mutability === 'view' || mutability === 'pure';

function addressesIn(frame: EvmCallFrame): string[] {
  return [...(frame.to ? [frame.to] : []), ...frame.calls.flatMap(addressesIn)];
}

/** The HTTP API. Page, API and live updates share one port. */
export function createApp({
  chains, storage, live, labels, sources, sourceLines, password, devToken, devSnapshots = true, hostnames = null, traceGas = TRACE_GAS,
  onChange = () => {}
}: AppDeps): Hono {
  const app = new Hono();
  const changed = (c: Context, change: string) => onChange(`${change}, by ${senderOf(c)}`);

  // Opcode traces one after the other: the node and Hearth hold every step in memory, so parallel ones would add up.
  let tracing: Promise<unknown> = Promise.resolve();
  const oneTraceAtATime = <T>(task: () => Promise<T>): Promise<T> => {
    const run = tracing.then(task, task);
    tracing = run.catch(() => undefined);
    return run;
  };
  // First of all, so that they cover everything added later, the page's files included.
  app.use(SECURE_HEADERS);
  // Before the password: a foreign name gets no login prompt that could fish for it.
  if (hostnames) {
    app.use(async (c, next) => {
      const name = hostnameOf(c.req.header('host'));
      if (!name || !hostnames.includes(name)) return c.text(`Hearth does not answer to ${name ?? 'a request without host name'}; see HEARTH_HOSTNAMES`, 403);
      await next();
    });
  }
  if (password) {
    // Guessing the password is slowed down per client: after too many failures it is turned away for a while.
    const logins = new LoginAttempts();
    app.use(async (c, next) => {
      const client = clientOf(c);
      const wait = logins.waitOf(client);
      if (wait > 0) return c.text('Too many failed logins; try again later', 429, { 'Retry-After': String(wait) });
      await next();
      if (!c.req.header('authorization')) return;
      if (c.res.status !== 401) logins.succeeded(client);
      else if (logins.failed(client)) console.warn(`Login: ${LOGIN_LIMIT} failed attempts from ${client}; turned away for ${LOGIN_WINDOW_MS / 60_000} minutes`);
    });
    app.use(basicAuth({ realm: 'Hearth', verifyUser: (_name, given) => tokenMatches(password, given) }));
  }
  // A web page may send plain text or forms to any address without asking; JSON from another page needs the
  // browser's permission, which Hearth never gives.
  // Bodies stay small; an artifact upload has its own, larger limit.
  const smallBodies = bodyLimit({ maxSize: MAX_BODY_BYTES, onError: (c) => c.json({ error: 'The request is larger than 1 MB' }, 413) });
  app.use('/api/*', except('/api/chains/:id/contracts/:address/verification', smallBodies));
  // An error no route expected: logged, and answered as JSON on the API, where the page reads JSON.
  app.onError((error, c) => {
    if (error instanceof HTTPException) return error.getResponse();
    console.error(`${c.req.method} ${c.req.path}: ${error.message.split('\n')[0]}`);
    return c.req.path.startsWith('/api/') ? c.json({ error: 'Internal error; the server log has the details' }, 500) : c.text('Internal error', 500);
  });
  app.use('/api/*', async (c, next) => {
    if (!CHANGING.has(c.req.method)) return next();
    if (!/^application\/json\b/i.test(c.req.header('content-type') ?? '')) return c.json({ error: 'Send JSON (content-type application/json)' }, 415);
    const origin = c.req.header('origin');
    if ((origin !== undefined && !sameHost(origin, c.req.header('host'))) || c.req.header('sec-fetch-site') === 'cross-site') {
      return c.json({ error: 'Changes come only from the page of this Hearth' }, 403);
    }
    return next();
  });

  /** Why a change is refused: Hearth is read-only, or the token is wrong or missing; null when it may go ahead. */
  const changeRefused = (c: Context) => {
    if (!devToken) return c.json({ error: READ_ONLY }, 403);
    if (!tokenMatches(devToken, c.req.header('x-hearth-dev-token'))) return c.json({ error: 'Wrong or missing dev token' }, 403);
    return null;
  };

  const verifiers = new Map(chains.map((chain) => [chain.chain.id, new EvmVerifier(chain, storage)]));
  /**
   * The verified contract at the address, or null. A failure, e.g. the node or the database out of reach, also gives
   * null, so pages still show what they can; it is logged, at most once a minute, so it is not taken for "not verified".
   */
  let verifyFailedAt = 0;
  const verifiedAt = async (chainId: string, address: string): Promise<EvmVerifiedContract | null> => {
    try {
      return await verifiers.get(chainId)!.verified(address);
    } catch (error) {
      if (Date.now() - verifyFailedAt >= 60_000) {
        verifyFailedAt = Date.now();
        console.error(`Verification of ${address} failed: ${error instanceof Error ? error.message.split('\n')[0] : String(error)}`);
      }
      return null;
    }
  };
  const chainOf = (c: Context) => chains.find((adapter) => adapter.chain.id === c.req.param('id'));
  const unknownChain = (c: Context) => c.json({ error: `Unknown chain ${c.req.param('id')}` }, 404);
  const notFound = (c: Context, what: string) => c.json({ error: `${what} not found` }, 404);
  const notAnAddress = (c: Context, value: string) => c.json({ error: `${value} is not an address` }, 400);

  const travels = new Map(
    chains.flatMap((adapter) => {
      const { dev } = adapter;
      if (!dev) return [];
      return [[adapter.chain.id, new TimeTravel(dev, async (number) => (await adapter.block(number))?.hash ?? null, devSnapshots)] as const];
    })
  );

  /**
   * A dev control: only on chains that have them; changing ones only with the configured token in the
   * `x-hearth-dev-token` header (a custom header, so other web pages cannot send it without asking).
   * A failing node call is reported with its message.
   */
  const devRoute =
    (changes: boolean, handler: (c: Context, dev: DevControls, travel: TimeTravel) => Promise<Response>) => async (c: Context) => {
      const chain = chainOf(c);
      if (!chain) return unknownChain(c);
      const travel = travels.get(chain.chain.id);
      if (!chain.dev || !travel) return c.json({ error: `${chain.chain.name} has no dev controls` }, 501);
      const refused = changes ? changeRefused(c) : null;
      if (refused) return refused;
      try {
        return await handler(c, chain.dev, travel);
      } catch (error) {
        return c.json({ error: error instanceof Error ? error.message.split('\n')[0] : String(error) }, 502);
      }
    };
  const wholeNumber = (value: unknown) => (typeof value === 'number' || typeof value === 'string') && /^-?\d+$/.test(String(value)) ? Number(value) : null;

  /** The verified contracts among the addresses, by address. Uses stored verifications only, so lists stay fast. */
  const abisOf = async (chainId: string, addresses: readonly (string | null)[]) => {
    const wanted = [...new Set(addresses.filter((a): a is string => a !== null))];
    const contracts = await storage.verifiedContracts(chainId, wanted);
    return new Map(contracts.map((contract) => [contract.address, contract.artifact.abi]));
  };

  /** Adds the name of the called function where the receiver is a verified contract. */
  const withMethods = async (chainId: string, transactions: readonly EvmTransaction[]) => {
    const abis = await abisOf(chainId, transactions.map((tx) => tx.to));
    return transactions.map((tx) => {
      const abi = tx.to ? abis.get(tx.to) : undefined;
      return { ...tx, methodName: abi ? (decodeCall(tx.input, abi)?.name ?? null) : null };
    });
  };

  /** Name, symbol and decimals of the tokens, asked live, by address; tokens that do not answer are left out. */
  const tokenInfos = async (chain: ChainAdapter, tokens: readonly string[]) => {
    const infos = await Promise.all([...new Set(tokens)].map((token) => chain.tokenInfo(token).catch(() => null)));
    return Object.fromEntries(infos.flatMap((info) => (info ? [[info.address, info]] : [])));
  };

  /** The source lines of a verified contract's code, when its build left them. */
  const linesOf = async (contract: EvmVerifiedContract | null | undefined): Promise<SourceLines | null> =>
    contract && sourceLines ? sourceLines(contract.artifact).catch(() => null) : null;

  /**
   * A call tree with contract names, decoded calls and revert reasons, as far as the contracts are verified,
   * and with the source lines of the called functions. With the run's opcode steps, a failed frame also
   * gets the line it stopped at.
   */
  const describedTrace = async (chain: ChainAdapter, trace: EvmCallFrame, steps: readonly EvmStep[] | null = null): Promise<unknown> => {
    const contracts = new Map<string, EvmVerifiedContract>();
    const lines = new Map<string, SourceLines>();
    for (const address of new Set(addressesIn(trace))) {
      const contract = await verifiedAt(chain.chain.id, address);
      if (!contract) continue;
      contracts.set(address, contract);
      const found = await linesOf(contract);
      if (found) lines.set(address, found);
    }
    const allAbis = [...contracts.values()].map((contract) => contract.artifact.abi);
    const stepsOf = steps ? stepsByFrame(trace, steps) : new Map<EvmCallFrame, readonly EvmStep[]>();
    const describe = (frame: EvmCallFrame): unknown => {
      const own = frame.to ? contracts.get(frame.to) : undefined;
      const call = own ? decodeCall(frame.input, own.artifact.abi) : null;
      // A creation runs its constructor code, which the deployed code's source map does not describe.
      const code = frame.to && !frame.type.startsWith('CREATE') ? lines.get(frame.to) : undefined;
      const ownSteps = stepsOf.get(frame);
      return {
        ...frame,
        contract: own ? own.artifact.name : null,
        call,
        source: code && call ? code.ofFunction(frame.input.slice(0, 10), call.name) : null,
        // An inner contract's error travels up unchanged, so every known ABI may explain it.
        revert: frame.error ? decodeRevert(frame.output, own ? [own.artifact.abi, ...allAbis] : allAbis) : null,
        revertSource: frame.error && code && ownSteps ? code.lastLineOf(ownSteps) : null,
        calls: frame.calls.map(describe)
      };
    };
    return describe(trace);
  };

  /** Whether a frame of the tree failed: then the opcode steps can tell where. */
  const failedIn = (frame: EvmCallFrame): boolean => Boolean(frame.error) || frame.calls.some(failedIn);

  app.get('/api/health', (c) => c.json({ status: 'ok' }));

  // `readOnly`: this Hearth takes no changes at all, so the page offers none.
  // With the oldest stored block: what was created before it is not known to Hearth.
  app.get('/api/chains', async (c) =>
    c.json(
      plain(
        await Promise.all(
          chains.map(async ({ chain, capabilities }) => ({ ...chain, capabilities, readOnly: !devToken, firstBlock: await storage.firstBlock(chain.id) }))
        )
      )
    )
  );

  // Names for addresses of the chain: address → name.
  app.get('/api/chains/:id/labels', async (c) => {
    const chain = chainOf(c);
    if (!chain) return unknownChain(c);
    return c.json(labels ? await labels(chain.chain.id) : {});
  });

  app.get('/api/chains/:id/blocks', async (c) => {
    const chain = chainOf(c);
    if (!chain) return unknownChain(c);
    return c.json(plain(await storage.latestBlocks(chain.chain.id, limitOf(c, 20))));
  });

  // A block by number or hash, with its transactions.
  app.get('/api/chains/:id/blocks/:ref', async (c) => {
    const chain = chainOf(c);
    if (!chain) return unknownChain(c);
    const ref = c.req.param('ref').toLowerCase();
    const id = chain.chain.id;
    const block = NUMBER.test(ref)
      ? await storage.block(id, BigInt(ref))
      : HASH.test(ref)
        ? await storage.blockByHash(id, ref)
        : null;
    if (!block) return notFound(c, `Block ${ref}`);
    return c.json(plain({ block, transactions: await withMethods(id, await storage.blockTransactions(id, block.number)) }));
  });

  app.get('/api/chains/:id/transactions', async (c) => {
    const chain = chainOf(c);
    if (!chain) return unknownChain(c);
    const id = chain.chain.id;
    return c.json(plain(await withMethods(id, await storage.latestTransactions(id, limitOf(c, 20)))));
  });

  // A transaction with its decoded call, its logs (decoded where possible) and its token transfers.
  app.get('/api/chains/:id/transactions/:hash', async (c) => {
    const chain = chainOf(c);
    if (!chain) return unknownChain(c);
    const id = chain.chain.id;
    const hash = c.req.param('hash').toLowerCase();
    const transaction = HASH.test(hash) ? await storage.transaction(id, hash) : null;
    if (!transaction) return notFound(c, `Transaction ${hash}`);

    const target = transaction.to ?? transaction.createdContract;
    // A receiver that was not verified yet gets a try against the known artifacts.
    const contract = target ? await verifiedAt(id, target) : null;
    const logs = await storage.transactionLogs(id, hash);
    const abis = await abisOf(id, logs.map((log) => log.address));
    const tokenTransfers = await storage.transactionTokenTransfers(id, hash);
    return c.json(
      plain({
        transaction,
        contract: contractSummary(contract),
        call: contract && transaction.to ? decodeCall(transaction.input, contract.artifact.abi) : null,
        logs: logs.map((log) => ({ ...log, decoded: decodeLog(log.topics, log.data, abis.get(log.address) ?? null) })),
        tokenTransfers,
        tokens: await tokenInfos(chain, tokenTransfers.map((t) => t.token))
      })
    );
  });

  // The call tree of a transaction, asked from the node, with decoded calls and revert reasons.
  app.get('/api/chains/:id/transactions/:hash/trace', async (c) => {
    const chain = chainOf(c);
    if (!chain) return unknownChain(c);
    if (!chain.capabilities.traces) return c.json({ error: `${chain.chain.name} offers no traces` }, 501);
    const hash = c.req.param('hash').toLowerCase();
    if (!HASH.test(hash)) return c.json({ error: `${hash} is not a transaction hash` }, 400);
    const trace = await chain.trace(hash);
    if (!trace) return notFound(c, `Trace of ${hash}`);
    const steps = chain.capabilities.opcodeTraces && failedIn(trace) && trace.gasUsed <= traceGas ? await oneTraceAtATime(() => chain.steps(hash)).catch(() => null) : null;
    return c.json(plain({ trace: await describedTrace(chain, trace, steps) }));
  });

  // An address: its current state, read live from the node, its contract and its transactions page by page.
  app.get('/api/chains/:id/addresses/:address', async (c) => {
    const chain = chainOf(c);
    if (!chain) return unknownChain(c);
    const id = chain.chain.id;
    const address = c.req.param('address').toLowerCase();
    if (!ADDRESS.test(address)) return notAnAddress(c, address);
    const limit = limitOf(c, 25);
    const transactions = await storage.addressTransactions(id, address, limit, transactionPosition(c.req.query('before')));
    const last = transactions.at(-1);
    const next = transactions.length === limit && last ? `${last.blockNumber}-${last.index}` : null;
    // Without the node the stored transactions are still worth showing.
    const account = await chain.account(address).catch(() => null);
    const contract = account?.isContract ? await verifiedAt(id, address) : null;
    return c.json(
      plain({
        address,
        account,
        contract: contractSummary(contract),
        creation: await storage.contractCreation(id, address),
        tokenStandard: await storage.tokenStandard(id, address),
        transactions: await withMethods(id, transactions),
        next
      })
    );
  });

  // The events a contract emitted, newest first, decoded with its ABI where it is verified.
  app.get('/api/chains/:id/addresses/:address/logs', async (c) => {
    const chain = chainOf(c);
    if (!chain) return unknownChain(c);
    const address = c.req.param('address').toLowerCase();
    if (!ADDRESS.test(address)) return notAnAddress(c, address);
    const limit = limitOf(c, 25);
    const logs = await storage.addressLogs(chain.chain.id, address, limit, logPosition(c.req.query('before')));
    const last = logs.at(-1);
    const next = logs.length === limit && last ? `${last.blockNumber}-${last.index}` : null;
    const abi = (await storage.verifiedContract(chain.chain.id, address))?.artifact.abi ?? null;
    return c.json(plain({ logs: logs.map((log) => ({ ...log, decoded: decodeLog(log.topics, log.data, abi) })), next }));
  });

  // The events of all contracts, newest first; `address` and `event` (a name) narrow them. Anvil only. An event the
  // contract's own ABI does not know is decoded with the other verified ones, e.g. behind a proxy.
  app.get('/api/chains/:id/events', async (c) => {
    const chain = chainOf(c);
    if (!chain) return unknownChain(c);
    if (!chain.capabilities.chainEvents) return c.json({ error: `${chain.chain.name} does not list the events of all contracts` }, 501);
    const id = chain.chain.id;
    const address = c.req.query('address')?.toLowerCase();
    if (address !== undefined && !ADDRESS.test(address)) return notAnAddress(c, address);
    const event = c.req.query('event');
    const limit = limitOf(c, 50);

    const contracts = new Map((await storage.verifiedContracts(id)).map((contract) => [contract.address, contract.artifact]));
    const known = eventsByTopic([...new Map([...contracts.values()].map((artifact) => [artifact.id, artifact.abi])).values()]);
    const topics = event === undefined ? undefined : [...known].filter(([, { name }]) => name === event).map(([topic]) => topic);
    const logs = await storage.chainLogs(id, limit, { address, topics }, logPosition(c.req.query('before')));
    const last = logs.at(-1);

    // What there is to choose from: every contract that emitted something, with the names of its events.
    const emitters = new Map<string, Set<string>>();
    for (const { address: emitter, topic0 } of await storage.emittedEvents(id)) {
      const names = emitters.get(emitter) ?? new Set();
      const name = topic0 && known.get(topic0)?.name;
      if (name) names.add(name);
      emitters.set(emitter, names);
    }
    const named = (log: EvmLog) => {
      const other = known.get(log.topics[0] ?? '');
      return decodeLog(log.topics, log.data, contracts.get(log.address)?.abi ?? null) ?? (other ? decodeLog(log.topics, log.data, [other]) : null);
    };
    return c.json(
      plain({
        logs: logs.map((log) => ({ ...log, decoded: named(log) })),
        next: logs.length === limit && last ? `${last.blockNumber}-${last.index}` : null,
        emitters: [...emitters].map(([emitter, names]) => ({ address: emitter, contract: contracts.get(emitter)?.name ?? null, events: [...names].sort() }))
      })
    );
  });

  app.get('/api/chains/:id/addresses/:address/token-transfers', async (c) => {
    const chain = chainOf(c);
    if (!chain) return unknownChain(c);
    const address = c.req.param('address').toLowerCase();
    if (!ADDRESS.test(address)) return notAnAddress(c, address);
    const limit = limitOf(c, 25);
    const transfers = await storage.addressTokenTransfers(chain.chain.id, address, limit, transferPosition(c.req.query('before')));
    const last = transfers.at(-1);
    const next = transfers.length === limit && last ? `${last.blockNumber}-${last.logIndex}-${last.batchIndex}` : null;
    return c.json(plain({ transfers, next, tokens: await tokenInfos(chain, transfers.map((t) => t.token)) }));
  });

  // What the address holds of each token, computed from the stored transfers, with what the tokens say about themselves.
  app.get('/api/chains/:id/addresses/:address/token-balances', async (c) => {
    const chain = chainOf(c);
    if (!chain) return unknownChain(c);
    const address = c.req.param('address').toLowerCase();
    if (!ADDRESS.test(address)) return notAnAddress(c, address);
    const balances = await storage.addressTokenBalances(chain.chain.id, address);
    return c.json(plain({ balances, tokens: await tokenInfos(chain, balances.map((b) => b.token)) }));
  });

  // A token: what it says about itself now, its standard, its holders and its newest transfers.
  app.get('/api/chains/:id/tokens/:address', async (c) => {
    const chain = chainOf(c);
    if (!chain) return unknownChain(c);
    const id = chain.chain.id;
    const address = c.req.param('address').toLowerCase();
    if (!ADDRESS.test(address)) return notAnAddress(c, address);
    const standard = await storage.tokenStandard(id, address);
    if (!standard) return notFound(c, `Token ${address}`);
    return c.json(
      plain({
        address,
        standard,
        info: await chain.tokenInfo(address).catch(() => null),
        contract: contractSummary(await verifiedAt(id, address)),
        holders: await storage.tokenHolders(id, address, limitOf(c, 50)),
        holderCount: await storage.tokenHolderCount(id, address)
      })
    );
  });

  app.get('/api/chains/:id/tokens/:address/transfers', async (c) => {
    const chain = chainOf(c);
    if (!chain) return unknownChain(c);
    const address = c.req.param('address').toLowerCase();
    if (!ADDRESS.test(address)) return notAnAddress(c, address);
    const limit = limitOf(c, 25);
    const transfers = await storage.tokenTransfers(chain.chain.id, address, limit, transferPosition(c.req.query('before')));
    const last = transfers.at(-1);
    const next = transfers.length === limit && last ? `${last.blockNumber}-${last.logIndex}-${last.batchIndex}` : null;
    return c.json(plain({ transfers, next }));
  });

  // The functions of a verified contract: those that only read and those that change state.
  app.get('/api/chains/:id/addresses/:address/functions', async (c) => {
    const chain = chainOf(c);
    if (!chain) return unknownChain(c);
    const address = c.req.param('address').toLowerCase();
    if (!ADDRESS.test(address)) return notAnAddress(c, address);
    const contract = await verifiedAt(chain.chain.id, address);
    if (!contract) return notFound(c, `Verified contract ${address}`);
    const { abi } = contract.artifact;
    const lines = await linesOf(contract);
    // Each function with the line it is defined at, where the build left its source map.
    const withSource = (fn: ContractFunction) => {
      const found = lines ? findFunction(abi, fn.signature) : null;
      return { ...fn, source: found ? lines!.ofFunction(toFunctionSelector(found), found.name) : null };
    };
    const { reads: readable, writes } = contractFunctions(abi);
    return c.json({ reads: readable.map(withSource), writes: writes.map(withSource) });
  });

  /** The `timestamp` of a request, or the answer that refuses it; undefined means now. */
  const timeOf = async (c: Context, chain: ChainAdapter, raw: unknown): Promise<{ timestamp?: number; refused?: Response }> => {
    const { timestamp } = (raw ?? {}) as { timestamp?: unknown };
    if (timestamp === undefined) return {};
    if (typeof timestamp !== 'number' || !Number.isInteger(timestamp) || timestamp < 1 || timestamp > MAX_TIMESTAMP) {
      return { refused: c.json({ error: 'Expected `timestamp` in unix seconds' }, 400) };
    }
    if (!(await chain.callsAtOtherTimes())) {
      return { refused: c.json({ error: `The node of ${chain.chain.name} cannot run calls at another time` }, 501) };
    }
    return { timestamp };
  };

  // Calls a reading function of a verified contract against the latest state, as of now or of `timestamp`; sends no transaction.
  app.post(
    '/api/chains/:id/addresses/:address/read',
    bodyLimit({ maxSize: MAX_CALL_BYTES, onError: (c) => c.json({ error: 'The arguments are larger than 256 KB' }, 413) }),
    async (c) => {
      const chain = chainOf(c);
      if (!chain) return unknownChain(c);
      const address = c.req.param('address').toLowerCase();
      if (!ADDRESS.test(address)) return notAnAddress(c, address);
      const raw = await jsonBody(c);
      const body = callBody(raw);
      if (!body) return c.json({ error: 'Expected JSON with signature and args' }, 400);
      const { timestamp, refused } = await timeOf(c, chain, raw);
      if (refused) return refused;
      const contract = await verifiedAt(chain.chain.id, address);
      if (!contract) return notFound(c, `Verified contract ${address}`);
      const { abi } = contract.artifact;
      const fn = findFunction(abi, body.signature);
      if (fn && !reads(fn.stateMutability)) return c.json({ error: `${body.signature} changes state; it cannot be read` }, 400);

      let call;
      try {
        call = encodeCall(abi, body.signature, body.args);
      } catch (error) {
        if (error instanceof ArgumentError) return c.json({ error: error.message }, 400);
        throw error;
      }
      const result = await chain.call({ to: address, data: call.data, ...(timestamp === undefined ? {} : { timestamp }) });
      if (!result.success) {
        return c.json(plain({ error: result.error ?? 'The call failed', revert: decodeRevert(result.output, [abi]) }), 422);
      }
      try {
        return c.json(plain({ outputs: decodeResult(call.fn, result.output ?? '0x') }));
      } catch {
        return c.json({ error: `The answer does not fit the outputs of ${body.signature}`, output: result.output }, 502);
      }
    }
  );

  // The state variables of a verified contract, read now by the storage layout of its artifact.
  app.get('/api/chains/:id/addresses/:address/storage', async (c) => {
    const chain = chainOf(c);
    if (!chain) return unknownChain(c);
    const address = c.req.param('address').toLowerCase();
    if (!ADDRESS.test(address)) return notAnAddress(c, address);
    const contract = await verifiedAt(chain.chain.id, address);
    if (!contract) return notFound(c, `Verified contract ${address}`);
    const layout = contract.artifact.storageLayout;
    if (!layout) return c.json({ layout: false, variables: [] });
    return c.json({ layout: true, variables: await readStorage(layout, (slot) => chain.storageAt(address, slot)) });
  });

  // The sources a verified contract was built from, read from the build whose artifact verified it.
  app.get('/api/chains/:id/addresses/:address/sources', async (c) => {
    const chain = chainOf(c);
    if (!chain) return unknownChain(c);
    const address = c.req.param('address').toLowerCase();
    if (!ADDRESS.test(address)) return notAnAddress(c, address);
    const contract = await verifiedAt(chain.chain.id, address);
    if (!contract) return notFound(c, `Verified contract ${address}`);
    const found = sources ? await sources(contract.artifact.id).catch(() => null) : null;
    if (!found) {
      return c.json({ error: `The sources of ${contract.artifact.name} are not at hand: they come with the builds in HEARTH_ARTIFACTS, not with an uploaded artifact` }, 404);
    }
    return c.json(found);
  });

  // Gas per called function of a contract, from the transactions sent straight to it; named with its ABI when verified.
  app.get('/api/chains/:id/addresses/:address/gas', async (c) => {
    const chain = chainOf(c);
    if (!chain) return unknownChain(c);
    const id = chain.chain.id;
    const address = c.req.param('address').toLowerCase();
    if (!ADDRESS.test(address)) return notAnAddress(c, address);
    const abi = (await storage.verifiedContract(id, address))?.artifact.abi ?? [];
    const names = new Map<string, string>(
      (abi as Abi)
        .filter((item): item is AbiFunction => item.type === 'function')
        .map((fn) => [toFunctionSelector(fn), signatureOf(fn.name, fn.inputs)])
    );
    const stats = await storage.functionGas(id, address);
    return c.json(
      plain(
        stats.map((stat) => ({
          ...stat,
          function: stat.selector === '0x' ? null : (names.get(stat.selector) ?? null),
          averageGas: stat.totalGas / BigInt(stat.calls)
        }))
      )
    );
  });

  /** When the contracts were created, by address, as far as stored blocks created them: block, time and transaction. */
  const creationsOf = async (chainId: string, addresses: readonly string[]) => {
    const creations = await storage.contractCreations(chainId, addresses);
    const times = new Map<bigint, number | null>();
    for (const { blockNumber } of creations) {
      if (!times.has(blockNumber)) times.set(blockNumber, (await storage.block(chainId, blockNumber))?.timestamp ?? null);
    }
    return new Map(
      creations.map(({ address, blockNumber, transactionHash }) => [address, { blockNumber, transactionHash, timestamp: times.get(blockNumber) ?? null }])
    );
  };

  // All verified contracts of the chain, with when they were created.
  app.get('/api/chains/:id/contracts', async (c) => {
    const chain = chainOf(c);
    if (!chain) return unknownChain(c);
    const contracts = await storage.verifiedContracts(chain.chain.id);
    const creations = await creationsOf(chain.chain.id, contracts.map((contract) => contract.address));
    return c.json(plain(contracts.map((contract) => ({ ...contractSummary(contract), creation: creations.get(contract.address) ?? null }))));
  });

  // Contracts Hearth has seen but not verified, most recently active first; opening one tries the verification.
  // Named addresses with code come first on the first page when the stored blocks never saw them.
  app.get('/api/chains/:id/contracts/unverified', async (c) => {
    const chain = chainOf(c);
    if (!chain) return unknownChain(c);
    const id = chain.chain.id;
    const events = chain.capabilities.chainEvents;
    const limit = limitOf(c, 50);
    const before = contractPosition(c.req.query('before'));
    const seen = await storage.unverifiedContracts(id, limit, { events, before });
    const named: string[] = [];
    if (!before && labels) {
      const names = Object.keys(await labels(id));
      const verified = new Set((await storage.verifiedContracts(id, names)).map((contract) => contract.address));
      for (const address of names) {
        if (verified.has(address)) continue;
        const inBlocks = (await storage.contractCreation(id, address)) || (events && (await storage.addressLogs(id, address, 1)).length > 0);
        if (!inBlocks && (await chain.account(address).catch(() => null))?.isContract) named.push(address);
      }
    }
    const creations = await creationsOf(id, seen.map((contract) => contract.address));
    const last = seen.at(-1);
    return c.json(
      plain({
        contracts: [
          ...named.map((address) => ({ address, seenAs: 'named', lastBlock: null, creation: null })),
          ...seen.map(({ address, lastBlock, created }) => ({
            address,
            seenAs: created ? 'created' : 'events',
            lastBlock,
            creation: creations.get(address) ?? null
          }))
        ],
        next: seen.length === limit && last ? `${last.lastBlock}-${last.address}` : null
      })
    );
  });

  // Verifies the contract at the address against an uploaded Foundry or Hardhat artifact; a change, so it takes the token.
  app.post(
    '/api/chains/:id/contracts/:address/verification',
    bodyLimit({ maxSize: MAX_ARTIFACT_BYTES, onError: (c) => c.json({ error: 'The artifact is larger than 10 MB' }, 413) }),
    async (c) => {
      const refused = changeRefused(c);
      if (refused) return refused;
      const chain = chainOf(c);
      if (!chain) return unknownChain(c);
      const address = c.req.param('address').toLowerCase();
      if (!ADDRESS.test(address)) return notAnAddress(c, address);
      let json: unknown;
      try {
        json = await c.req.json();
      } catch {
        return c.json({ error: 'The body is not JSON' }, 400);
      }
      const artifact = parseArtifact(json);
      if (!artifact) {
        return c.json({ error: 'Not a Foundry or Hardhat artifact of a deployable contract (abi and deployed bytecode)' }, 400);
      }
      if ((await chain.code(address)) === '0x') return c.json({ error: `No contract is deployed at ${address}` }, 422);
      const contract = await verifiers.get(chain.chain.id)!.verify(address, [artifact]);
      if (!contract) return c.json({ error: `The deployed code does not match ${artifact.name}` }, 422);
      if (contract.artifact.id === artifact.id) changed(c, `${address} verified as ${artifact.name} (${contract.match}) from an upload`);
      return c.json(contractSummary(contract));
    }
  );

  // What a search term points at: a block number, a transaction or block hash, or an address.
  app.get('/api/chains/:id/search', async (c) => {
    const chain = chainOf(c);
    if (!chain) return unknownChain(c);
    const term = (c.req.query('q') ?? '').trim().toLowerCase();
    const id = chain.chain.id;
    if (NUMBER.test(term) && (await storage.block(id, BigInt(term)))) return c.json({ kind: 'block', id: term });
    if (HASH.test(term) && (await storage.transaction(id, term))) return c.json({ kind: 'transaction', id: term });
    if (HASH.test(term) && (await storage.blockByHash(id, term))) return c.json({ kind: 'block', id: term });
    if (ADDRESS.test(term)) return c.json({ kind: 'address', id: term });
    return c.json({ error: `Nothing found for "${term}"` }, 404);
  });

  /** The call of a writing function as a form sends it (signature, args, from, value), or the answer that refuses it. */
  const writingCall = async (c: Context, chain: ChainAdapter, raw: unknown): Promise<WritingCall | { refused: Response }> => {
    const address = c.req.param('address')!.toLowerCase();
    if (!ADDRESS.test(address)) return { refused: notAnAddress(c, address) };
    const body = callBody(raw);
    const { from, value } = (raw ?? {}) as { from?: unknown; value?: unknown };
    if (!body) return { refused: c.json({ error: 'Expected JSON with signature and args' }, 400) };
    if (typeof from !== 'string' || !ADDRESS.test(from.toLowerCase())) return { refused: c.json({ error: 'Expected `from`, the sending address' }, 400) };
    if (value !== undefined && (typeof value !== 'string' || !/^\d+$/.test(value))) return { refused: c.json({ error: 'Expected `value` in wei as a decimal string' }, 400) };
    const contract = await verifiedAt(chain.chain.id, address);
    if (!contract) return { refused: notFound(c, `Verified contract ${address}`) };
    const { abi } = contract.artifact;
    const fn = findFunction(abi, body.signature);
    if (fn && reads(fn.stateMutability)) return { refused: c.json({ error: `${body.signature} only reads; use read` }, 400) };
    if (fn && fn.stateMutability !== 'payable' && value && value !== '0') return { refused: c.json({ error: `${body.signature} takes no ether` }, 400) };

    let call;
    try {
      call = encodeCall(abi, body.signature, body.args);
    } catch (error) {
      if (error instanceof ArgumentError) return { refused: c.json({ error: error.message }, 400) };
      throw error;
    }
    const transaction: DevTransaction = { from: from.toLowerCase(), to: address, data: call.data, ...(value ? { value: BigInt(value) } : {}) };
    return { abi, fn: call.fn, transaction };
  };

  // Runs a writing function without sending it: what it would return or why it would fail, with its call tree, as of now
  // or of `timestamp`. Nothing changes, so no dev token is asked.
  app.post(
    '/api/chains/:id/addresses/:address/test-run',
    bodyLimit({ maxSize: MAX_CALL_BYTES, onError: (c) => c.json({ error: 'The arguments are larger than 256 KB' }, 413) }),
    async (c) => {
      const chain = chainOf(c);
      if (!chain) return unknownChain(c);
      if (!chain.capabilities.traces) return c.json({ error: `${chain.chain.name} offers no traces` }, 501);
      const raw = await jsonBody(c);
      const call = await writingCall(c, chain, raw);
      if ('refused' in call) return call.refused;
      const { timestamp, refused } = await timeOf(c, chain, raw);
      if (refused) return refused;

      let trace;
      const request = { ...call.transaction, ...(timestamp === undefined ? {} : { timestamp }) };
      try {
        trace = await chain.traceCall(request);
      } catch (error) {
        return c.json({ error: error instanceof Error ? error.message : String(error) }, 502);
      }
      const outputs = trace.error ? [] : decodeResult(call.fn, trace.output ?? '0x');
      const steps = chain.capabilities.opcodeTraces && failedIn(trace) && trace.gasUsed <= traceGas ? await oneTraceAtATime(() => chain.stepsOfCall(request)).catch(() => null) : null;
      return c.json(plain({ success: !trace.error, outputs, trace: await describedTrace(chain, trace, steps) }));
    }
  );

  // Sends a transaction to a writing function of a verified contract, from an account of the node or any address
  // (impersonated). It is tried first against the latest state; a call that would revert is not sent.
  app.post(
    '/api/chains/:id/addresses/:address/write',
    bodyLimit({ maxSize: MAX_CALL_BYTES, onError: (c) => c.json({ error: 'The arguments are larger than 256 KB' }, 413) }),
    devRoute(true, async (c, dev) => {
      const chain = chainOf(c)!;
      const call = await writingCall(c, chain, await jsonBody(c));
      if ('refused' in call) return call.refused;
      const { abi, transaction } = call;
      const trial = await chain.call(transaction);
      if (!trial.success) {
        return c.json(plain({ error: trial.error ?? 'The call would fail', revert: decodeRevert(trial.output, [abi]) }), 422);
      }
      const hash = (await dev.send(transaction)).toLowerCase();
      changed(c, `sent ${call.fn.name} to ${transaction.to} from ${transaction.from} in ${hash}`);
      return c.json({ hash });
    })
  );

  // The dev chain now: its latest block and time, the waypoints to go back to, and whether changing is enabled.
  app.get(
    '/api/chains/:id/dev',
    devRoute(false, async (c, dev, travel) => 
      c.json(plain({ enabled: Boolean(devToken), snapshots: travel.snapshots, maxWaypoints: MAX_WAYPOINTS, latest: await dev.latest(), waypoints: await travel.waypoints() }))
    )
  );

  app.get('/api/chains/:id/dev/accounts', devRoute(false, async (c, dev) => c.json({ accounts: await dev.accounts() })));

  // Time travel: `to` a unix time or `by` seconds from the latest block, forwards or backwards; saves a waypoint first
  // unless snapshots are off.
  app.post(
    '/api/chains/:id/dev/time',
    devRoute(true, async (c, dev, travel) => {
      const { to, by } = ((await jsonBody(c)) ?? {}) as { to?: unknown; by?: unknown };
      const target = to !== undefined ? wholeNumber(to) : by !== undefined && wholeNumber(by) !== null ? (await dev.latest()).timestamp + wholeNumber(by)! : null;
      if (target === null || !Number.isSafeInteger(target) || target <= 0) {
        return c.json({ error: 'Expected `to` (unix seconds) or `by` (seconds, may be negative) giving a time after 1970' }, 400);
      }
      let waypoint;
      try {
        waypoint = await travel.jump(target);
      } catch (error) {
        if (error instanceof WaypointsFull) return c.json({ error: error.message }, 409);
        throw error;
      }
      changed(c, `clock moved to ${new Date(target * 1000).toISOString()}`);
      return c.json(plain({ waypoint, latest: await dev.latest() }));
    })
  );

  // Back to the chain as it was before a jump: state, blocks and time; later waypoints are gone.
  app.post(
    '/api/chains/:id/dev/back',
    devRoute(true, async (c, dev, travel) => {
      const { id } = ((await jsonBody(c)) ?? {}) as { id?: unknown };
      if (typeof id !== 'string' || !(await travel.back(id))) return c.json({ error: 'No such waypoint' }, 404);
      changed(c, 'chain back to the state before a jump');
      return c.json(plain({ latest: await dev.latest() }));
    })
  );

  app.post(
    '/api/chains/:id/dev/mine',
    devRoute(true, async (c, dev) => {
      const blocks = wholeNumber(((await jsonBody(c)) as { blocks?: unknown } | undefined)?.blocks ?? 1);
      if (blocks === null || blocks < 1 || blocks > MAX_MINED_BLOCKS) return c.json({ error: `Expected 1 to ${MAX_MINED_BLOCKS} blocks` }, 400);
      await dev.mine(blocks);
      changed(c, `${blocks} block(s) mined`);
      return c.json(plain({ latest: await dev.latest() }));
    })
  );

  app.post(
    '/api/chains/:id/dev/balance',
    devRoute(true, async (c, dev) => {
      const { address, wei } = ((await jsonBody(c)) ?? {}) as { address?: unknown; wei?: unknown };
      if (typeof address !== 'string' || !ADDRESS.test(address.toLowerCase())) return c.json({ error: 'Expected an address' }, 400);
      if (typeof wei !== 'string' || !/^\d+$/.test(wei)) return c.json({ error: 'Expected wei as a decimal string' }, 400);
      await dev.setBalance(address.toLowerCase(), BigInt(wei));
      changed(c, `balance of ${address.toLowerCase()} set to ${wei} wei`);
      return c.json({ address: address.toLowerCase(), wei });
    })
  );

  // Server-sent events: `blocks` for new blocks, `reset` when the chain started again, `verified` when contracts got their names.
  app.get('/api/chains/:id/stream', (c) => {
    const chain = chainOf(c);
    if (!chain) return unknownChain(c);
    const id = chain.chain.id;
    // Behind nginx: without this header it buffers the stream, and new blocks reach the page only in bursts.
    c.header('X-Accel-Buffering', 'no');
    return streamSSE(c, async (stream) => {
      const unsubscribe = live.subscribe((event) => {
        if (event.chainId !== id) return;
        void stream.writeSSE({ event: event.type, data: JSON.stringify(plain(event)) });
      });
      stream.onAbort(unsubscribe);
      while (!stream.aborted) {
        await stream.writeSSE({ event: 'ping', data: '' });
        await stream.sleep(15000);
      }
      unsubscribe();
    });
  });

  return app;
}
