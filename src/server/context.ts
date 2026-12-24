import type { Context } from 'hono';
import type {
  ChainAdapter,
  DevControls,
  DevTransaction,
  EvmArtifact,
  EvmCallFrame,
  EvmSources,
  EvmStep,
  EvmTransaction,
  EvmVerifiedContract,
  Storage
} from '../core/index.ts';
import { ArgumentError, encodeCall, findFunction } from '../families/evm/contract-io.ts';
import { decodeCall, decodeRevert } from '../families/evm/decode.ts';
import { stepsByFrame, type SourceLines } from '../families/evm/source-lines.ts';
import { EvmVerifier } from '../families/evm/verifier.ts';
import type { LiveHub } from './live.ts';
import { TimeTravel, tokenMatches } from './time-travel.ts';
import { ADDRESS, MAX_TIMESTAMP, MAX_WAITING_TRACES, READ_ONLY, TRACE_GAS, senderOf, callBody, reads, addressesIn, type WritingCall } from './http.ts';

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

/**
 * What the routes share: the dependencies and the helpers that hold state, e.g. the verifiers, the time travel per
 * chain and the queue of opcode traces.
 */
export function createContext({
  chains, storage, live, labels, sources, sourceLines, devToken, devSnapshots = true, traceGas = TRACE_GAS,
  onChange = () => {}
}: AppDeps) {
  const changed = (c: Context, change: string) => onChange(`${change}, by ${senderOf(c)}`);

  // Opcode traces one after the other: the node and Hearth hold every step in memory, so parallel ones would add up.
  // At most a few wait; a further one gets no steps, so the answer only lacks the line a call stopped at.
  let tracing: Promise<unknown> = Promise.resolve();
  let waiting = 0;
  const oneTraceAtATime = async <T>(task: () => Promise<T>): Promise<T | null> => {
    if (waiting >= MAX_WAITING_TRACES) return null;
    waiting++;
    const run = tracing.then(task, task);
    tracing = run.catch(() => undefined);
    try {
      return await run;
    } finally {
      waiting--;
    }
  };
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

  return {
    chains,
    storage,
    live,
    labels,
    sources,
    sourceLines,
    devToken,
    traceGas,
    changed,
    oneTraceAtATime,
    changeRefused,
    verifiers,
    verifiedAt,
    chainOf,
    unknownChain,
    notFound,
    notAnAddress,
    travels,
    devRoute,
    wholeNumber,
    abisOf,
    withMethods,
    tokenInfos,
    linesOf,
    describedTrace,
    failedIn,
    timeOf,
    creationsOf,
    writingCall
  };
}

export type ApiContext = ReturnType<typeof createContext>;
