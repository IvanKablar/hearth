import { BlockNotFoundError, createPublicClient, erc20Abi, http, type Address, type PublicClient } from 'viem';
import type {
  BlockData,
  BlockHeader,
  CallRequest,
  CallResult,
  ChainAdapter,
  ChainCapabilities,
  ChainRef,
  EvmAccount,
  EvmCallFrame,
  EvmLog,
  EvmStep,
  EvmTokenInfo,
  EvmTransaction
} from '../../core/index.ts';
import { contractCreationsOf, type BlockTrace } from './contract-creations.ts';
import { tokenTransfersOf } from './token-transfers.ts';

/** A call frame as `debug_traceTransaction` with the `callTracer` returns it. */
interface RawFrame {
  type: string;
  from: string;
  to?: string;
  value?: string;
  gasUsed: string;
  input: string;
  output?: string;
  error?: string;
  calls?: RawFrame[];
}

const lower = (hex: string) => hex.toLowerCase();

const HEX = /^0x[0-9a-fA-F]*$/;

/**
 * The revert data in a failed call's error: JSON-RPC puts it in `data`, sometimes nested,
 * and viem wraps the error in causes.
 */
export function revertDataOf(error: unknown): string | null {
  for (let current: unknown = error, depth = 0; current && depth < 8; depth++) {
    const data = (current as { data?: unknown }).data;
    if (typeof data === 'string' && HEX.test(data)) return data;
    const nested = (data as { data?: unknown } | undefined)?.data;
    if (typeof nested === 'string' && HEX.test(nested)) return nested;
    current = (current as { cause?: unknown }).cause;
  }
  return null;
}

/** The node's own words for a failed call, without viem's added explanations. */
function nodeMessage(error: unknown): string {
  for (let current: unknown = error, depth = 0; current && depth < 8; depth++) {
    const details = (current as { details?: unknown }).details;
    if (typeof details === 'string' && details) return details;
    current = (current as { cause?: unknown }).cause;
  }
  return error instanceof Error ? error.message.split('\n')[0]! : String(error);
}

const quantity = (value: bigint) => `0x${value.toString(16)}`;

/** Code that returns the block time it sees; run without being deployed. */
const CLOCK_CODE = '0x4260005260206000f3';

/** Any time no chain is at: 18 May 2033. */
const PROBE_TIME = 2_000_000_000;

/** A call for the node, with a gas cap: without one the node lets it run up to the block gas limit, which may be huge. */
const callObject = ({ to, data, from, value }: CallRequest, gas: bigint) => ({
  to,
  data,
  gas: quantity(gas),
  ...(from ? { from } : {}),
  ...(value ? { value: quantity(value) } : {})
});

/** Gas for calls, test runs and trials before sending, unless configured otherwise. */
export const CALL_GAS = 30_000_000n;

export interface EvmAdapterOptions {
  /** Gas cap for calls, test runs and trials before sending; `CALL_GAS` when left out. */
  readonly callGas?: bigint;
}

/** The struct logger without stack, storage and memory: only where each step was and how deep. */
const STEP_TRACER = { disableStack: true, disableStorage: true, enableMemory: false, enableReturnData: false };

const stepsOf = (raw: unknown): EvmStep[] => {
  const logs = (raw as { structLogs?: { pc: number; op: string; depth: number }[] } | null)?.structLogs ?? [];
  return logs.map(({ pc, op, depth }) => ({ pc, op, depth }));
};

const frameOf = (raw: RawFrame): EvmCallFrame => ({
  type: raw.type,
  from: lower(raw.from),
  to: raw.to ? lower(raw.to) : null,
  value: BigInt(raw.value ?? '0x0'),
  gasUsed: BigInt(raw.gasUsed),
  input: raw.input,
  output: raw.output ?? null,
  error: raw.error ?? null,
  calls: (raw.calls ?? []).map(frameOf)
});

/**
 * Reads an EVM chain over JSON-RPC. Adapters for concrete chains set the capabilities.
 *
 * An empty block costs one call. A block with transactions costs two, however many it has: the block
 * with its transactions and all receipts of the block at once. With `capabilities.blockTraces`
 * it costs a third: its traces, to find contracts that contracts
 * create. Calls made at the same time travel in one HTTP request (JSON-RPC batch).
 */
export class EvmAdapter implements ChainAdapter {
  readonly chain: ChainRef;
  readonly capabilities: ChainCapabilities;
  protected readonly client: PublicClient;
  /** Set once the node has shown that it runs calls at another time. */
  private otherTimes = false;

  private readonly callGas: bigint;

  constructor(chain: ChainRef, capabilities: ChainCapabilities, rpcUrl: string, { callGas = CALL_GAS }: EvmAdapterOptions = {}) {
    this.chain = chain;
    this.capabilities = capabilities;
    this.client = createPublicClient({ transport: http(rpcUrl, { batch: true }) });
    this.callGas = callGas;
  }

  headNumber(): Promise<bigint> {
    return this.client.getBlockNumber({ cacheTime: 0 });
  }

  async block(number: bigint): Promise<BlockHeader | null> {
    try {
      const block = await this.client.getBlock({ blockNumber: number });
      return this.header(block.number, block.hash, block.parentHash, block.timestamp, block.transactions.length);
    } catch (error) {
      if (error instanceof BlockNotFoundError) return null;
      throw error;
    }
  }

  async blockData(number: bigint): Promise<BlockData | null> {
    let block;
    try {
      block = await this.client.getBlock({ blockNumber: number, includeTransactions: true });
    } catch (error) {
      if (error instanceof BlockNotFoundError) return null;
      throw error;
    }
    // By hash, so the receipts belong to exactly this block even if the chain restarted meanwhile.
    const empty = block.transactions.length === 0;
    const [receipts, traces] = await Promise.all([
      empty ? [] : this.client.getBlockReceipts({ blockHash: block.hash }),
      empty || !this.capabilities.blockTraces ? null : this.blockTraces(block.number)
    ]);
    // The trace API only takes a number; if the chain restarted in between, the traces belong to another block.
    if (traces?.some((trace) => trace.blockHash && lower(trace.blockHash) !== lower(block.hash))) {
      throw new Error(`Block ${number} changed while it was read`);
    }
    const receiptOf = new Map(receipts.map((receipt) => [lower(receipt.transactionHash), receipt]));

    const transactions: EvmTransaction[] = block.transactions.map((tx, position) => {
      const receipt = receiptOf.get(lower(tx.hash));
      if (!receipt) throw new Error(`Block ${number}: no receipt for transaction ${tx.hash}`);
      return {
        chainId: this.chain.id,
        hash: lower(tx.hash),
        blockNumber: block.number,
        index: tx.transactionIndex ?? position,
        from: lower(tx.from),
        to: tx.to ? lower(tx.to) : null,
        createdContract: receipt.contractAddress ? lower(receipt.contractAddress) : null,
        value: tx.value,
        nonce: tx.nonce,
        input: tx.input,
        status: receipt.status,
        gasUsed: receipt.gasUsed,
        gasPrice: receipt.effectiveGasPrice
      };
    });

    const logs: EvmLog[] = receipts.flatMap((receipt) =>
      receipt.logs.map((log, position) => ({
        chainId: this.chain.id,
        blockNumber: block.number,
        index: log.logIndex ?? position,
        transactionHash: lower(receipt.transactionHash),
        address: lower(log.address),
        topics: log.topics.map(lower),
        data: log.data
      }))
    );

    return {
      family: 'evm',
      header: this.header(block.number, block.hash, block.parentHash, block.timestamp, transactions.length),
      transactions,
      logs,
      tokenTransfers: tokenTransfersOf(logs),
      contractCreations: contractCreationsOf(transactions, traces)
    };
  }

  async call(request: CallRequest): Promise<CallResult> {
    try {
      const output = await this.ethCall(callObject(request, this.callGas), request.timestamp);
      return { success: true, output, error: null };
    } catch (error) {
      const output = revertDataOf(error);
      // A node that cannot be reached is no answer about the call.
      if (output === null && !/revert/i.test(nodeMessage(error))) throw error;
      return { success: false, output, error: nodeMessage(error) };
    }
  }

  async traceCall(request: CallRequest): Promise<EvmCallFrame> {
    try {
      return frameOf(await this.debugCall(callObject(request, this.callGas), request.timestamp));
    } catch (error) {
      // E.g. a sender without the ether it wants to send: the node refuses before anything runs.
      throw new Error(nodeMessage(error), { cause: error });
    }
  }

  async steps(hash: string): Promise<EvmStep[] | null> {
    const steps = stepsOf(await this.request('debug_traceTransaction', [hash, STEP_TRACER]).catch(() => null));
    if (steps.length > 0) return steps;
    // Anvil keeps the steps of mined transactions only when started with --steps-tracing. Otherwise the
    // transaction runs again as a call on the state before its block: the same run when it came first in it.
    const tx = (await this.request('eth_getTransactionByHash', [hash])) as {
      from: string; to: string | null; input: string; value: string; gas: string; blockNumber: string | null; transactionIndex: string | null;
    } | null;
    if (!tx?.to || !tx.blockNumber || BigInt(tx.transactionIndex ?? '0x1') !== 0n) return null;
    const block = (await this.request('eth_getBlockByNumber', [tx.blockNumber, false])) as { timestamp: string } | null;
    if (!block) return null;
    const call = { from: tx.from, to: tx.to, data: tx.input, value: tx.value, gas: tx.gas };
    const before = quantity(BigInt(tx.blockNumber) - 1n);
    const options = { ...STEP_TRACER, blockOverrides: { number: tx.blockNumber, time: block.timestamp } };
    const replayed = stepsOf(await this.request('debug_traceCall', [call, before, options]).catch(() => null));
    return replayed.length > 0 ? replayed : null;
  }

  async stepsOfCall(request: CallRequest): Promise<EvmStep[]> {
    const at = request.timestamp === undefined ? {} : { blockOverrides: { time: quantity(BigInt(request.timestamp)) } };
    return stepsOf(await this.request('debug_traceCall', [callObject(request, this.callGas), 'latest', { ...STEP_TRACER, ...at }]));
  }

  async callsAtOtherTimes(): Promise<boolean> {
    if (this.otherTimes) return true;
    const probe = { data: CLOCK_CODE };
    const answers = await Promise.all([
      this.ethCall(probe, PROBE_TIME),
      ...(this.capabilities.traces ? [this.debugCall(probe, PROBE_TIME).then((frame) => frame.output ?? '0x')] : [])
    ]).catch(() => []);
    this.otherTimes = answers.length > 0 && answers.every((answer) => answer !== '0x' && BigInt(answer) === BigInt(PROBE_TIME));
    return this.otherTimes;
  }

  private ethCall(call: object, timestamp: number | undefined): Promise<string> {
    // State overrides come third, block overrides fourth.
    const at = timestamp === undefined ? [] : [{}, { time: quantity(BigInt(timestamp)) }];
    return this.request('eth_call', [call, 'latest', ...at]) as Promise<string>;
  }

  private debugCall(call: object, timestamp: number | undefined): Promise<RawFrame> {
    const at = timestamp === undefined ? {} : { blockOverrides: { time: quantity(BigInt(timestamp)) } };
    return this.request('debug_traceCall', [call, 'latest', { tracer: 'callTracer', ...at }]) as Promise<RawFrame>;
  }

  async storageAt(address: string, slot: bigint): Promise<string> {
    const word = await this.client.getStorageAt({ address: address as Address, slot: quantity(slot) as `0x${string}` });
    return (word ?? `0x${'0'.repeat(64)}`).toLowerCase();
  }

  protected request(method: string, params: unknown[]): Promise<unknown> {
    // Trace and debug methods are not in viem's typed RPC schema.
    return (this.client.request as (args: { method: string; params: unknown[] }) => Promise<unknown>)({ method, params });
  }

  private async blockTraces(number: bigint): Promise<BlockTrace[]> {
    return (await this.request('trace_block', [`0x${number.toString(16)}`])) as BlockTrace[];
  }

  async account(address: string): Promise<EvmAccount> {
    const target = address as Address;
    const [balance, nonce, code] = await Promise.all([
      this.client.getBalance({ address: target }),
      this.client.getTransactionCount({ address: target }),
      this.client.getCode({ address: target })
    ]);
    return { address: lower(address), balance, nonce, isContract: code !== undefined && code !== '0x' };
  }

  async code(address: string): Promise<string> {
    return (await this.client.getCode({ address: address as Address })) ?? '0x';
  }

  async tokenInfo(address: string): Promise<EvmTokenInfo> {
    const read = <T>(functionName: 'name' | 'symbol' | 'decimals') =>
      this.client.readContract({ address: address as Address, abi: erc20Abi, functionName }) as Promise<T>;
    const [name, symbol, decimals] = await Promise.allSettled([read<string>('name'), read<string>('symbol'), read<number>('decimals')]);
    return {
      address: lower(address),
      name: name.status === 'fulfilled' ? name.value : null,
      symbol: symbol.status === 'fulfilled' ? symbol.value : null,
      decimals: decimals.status === 'fulfilled' ? Number(decimals.value) : null
    };
  }

  async trace(hash: string): Promise<EvmCallFrame | null> {
    // geth, Anvil and others answer it the same way.
    let raw: RawFrame;
    try {
      raw = (await this.request('debug_traceTransaction', [hash, { tracer: 'callTracer' }])) as RawFrame;
    } catch (error) {
      if (error instanceof Error && /not found/i.test(error.message)) return null;
      throw error;
    }
    return frameOf(raw);
  }

  private header(number: bigint, hash: string, parentHash: string, timestamp: bigint, count: number): BlockHeader {
    return {
      chainId: this.chain.id,
      number,
      hash: lower(hash),
      parentHash: lower(parentHash),
      timestamp: Number(timestamp),
      transactionCount: count
    };
  }
}
