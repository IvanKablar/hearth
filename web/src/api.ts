import { useEffect, useState } from 'react';

// Shapes of the API answers. Large numbers (block numbers, wei) arrive as decimal strings.

export interface Chain {
  id: string;
  name: string;
  capabilities: { devControls: boolean; traces: boolean; blockTraces: boolean; chainEvents: boolean; opcodeTraces: boolean; finality: string[]; reorgs: boolean; resets: boolean };
  /** This Hearth takes no changes: no dev controls, no sending, no uploads. */
  readOnly: boolean;
  /** The oldest block Hearth read; what was created before it, it did not see. Null before the first block. */
  firstBlock: string | null;
}

/** The dev chain now, and the waypoints to go back to (the chain right before each time jump). */
export interface DevState {
  enabled: boolean;
  /** Whether jumps save the state first, to go back to. */
  snapshots: boolean;
  latest: { number: string; hash: string; timestamp: number };
  /** Waypoints Hearth keeps at most; going back to one frees it and the later ones. */
  maxWaypoints: number;
  waypoints: { id: string; block: string; hash: string; timestamp: number; target: number }[];
}

const DEV_TOKEN_KEY = 'hearth-dev-token';

/** The dev token as typed into the control panel; kept in this browser only. */
export const devToken = {
  get: () => window.localStorage.getItem(DEV_TOKEN_KEY) ?? '',
  set: (token: string) => window.localStorage.setItem(DEV_TOKEN_KEY, token)
};

/** A change on the dev chain, with the token in the header the server checks. */
export function postDev<T>(path: string, body: unknown): Promise<T> {
  return postJson<T>(path, JSON.stringify(body), { 'x-hearth-dev-token': devToken.get() });
}

export interface Block {
  number: string;
  hash: string;
  parentHash: string;
  timestamp: number;
  transactionCount: number;
}

export interface Transaction {
  hash: string;
  blockNumber: string;
  index: number;
  from: string;
  to: string | null;
  createdContract: string | null;
  value: string;
  nonce: number;
  input: string;
  status: 'success' | 'reverted';
  gasUsed: string;
  gasPrice: string;
  /** Name of the called function when the receiver is a verified contract (lists only). */
  methodName?: string | null;
}

/** A function call, event or error decoded with an ABI. Values keep their JSON form; numbers are strings. */
export interface Decoded {
  name: string;
  signature: string;
  args: { name: string; type: string; value: unknown }[];
}

export interface TokenTransfer {
  blockNumber: string;
  logIndex: number;
  batchIndex: number;
  transactionHash: string;
  token: string;
  standard: 'ERC-20' | 'ERC-721' | 'ERC-1155';
  from: string;
  to: string;
  value: string;
  tokenId: string | null;
}

export interface TokenInfo {
  address: string;
  name: string | null;
  symbol: string | null;
  decimals: number | null;
}

/** A verified contract as the API describes it. */
export interface Contract {
  address: string;
  match: 'full' | 'partial';
  name: string;
  sourcePath: string;
  compiler: string | null;
  /** A hash of the compiled code: two builds of a contract with the same name differ in it. */
  version: string;
}

/** When a contract was created, as far as Hearth read the block. */
export interface CreatedAt {
  blockNumber: string;
  transactionHash: string;
  /** Unix seconds; null when the block is not stored. */
  timestamp: number | null;
}

/** A verified contract in the list, with when it was created; null when that was before the blocks Hearth read. */
export interface ListedContract extends Contract {
  creation: CreatedAt | null;
}

/** A contract Hearth saw but did not verify: named, created in the blocks it read, or emitting events there. */
export interface UnverifiedContract {
  address: string;
  seenAs: 'named' | 'created' | 'events';
  /** The last block Hearth read in which it was created or emitted an event; null for named ones. */
  lastBlock: string | null;
  creation: CreatedAt | null;
}

export interface UnverifiedPage {
  contracts: UnverifiedContract[];
  /** Pass as `before` to get the next page; null on the last page. */
  next: string | null;
}

export interface CallFrame {
  type: string;
  from: string;
  to: string | null;
  value: string;
  gasUsed: string;
  input: string;
  output: string | null;
  error: string | null;
  contract: string | null;
  call: Decoded | null;
  revert: Decoded | null;
  /** Where the called function is defined. */
  source?: SourceLine | null;
  /** The line a failed frame stopped at. */
  revertSource?: SourceLine | null;
  calls: CallFrame[];
}

export interface Log {
  blockNumber: string;
  index: number;
  transactionHash: string;
  address: string;
  topics: string[];
  data: string;
  decoded?: Decoded | null;
}

/** Gas of the transactions that called one function of a contract directly. */
export interface FunctionGas {
  selector: string;
  /** Signature from the ABI of a verified contract; null when unknown or for calls without data. */
  function: string | null;
  calls: number;
  reverted: number;
  totalGas: string;
  averageGas: string;
  maxGas: string;
}

/** A state variable as read now; struct members nested. */
export interface StorageVariable {
  label: string;
  type: string;
  slot: string;
  offset: number;
  value: string | boolean | null;
  note: string | null;
  members?: StorageVariable[];
}

/** The sources a verified contract was built from, as far as the build left them. */
export interface ContractSources {
  /** Path of the file that defines the contract. */
  main: string;
  files: { path: string; content: string }[];
  /** Files the build used that cannot be shown, with the reason. */
  missing: { path: string; reason: string }[];
}

export interface StorageView {
  /** False when the build gave no storage layout. */
  layout: boolean;
  variables: StorageVariable[];
}

/** A page of the events an address emitted. */
export interface LogPage {
  logs: Log[];
  next: string | null;
}

/** A page of the events of all contracts, and every contract that emitted events so far with their names. */
export interface ChainEventPage {
  logs: (Log & { timestamp: number })[];
  next: string | null;
  emitters: { address: string; contract: string | null; events: string[] }[];
}

export interface Account {
  balance: string;
  nonce: number;
  isContract: boolean;
}

export interface BlockDetails {
  block: Block;
  transactions: Transaction[];
}

export interface TransactionDetails {
  transaction: Transaction;
  /** The verified contract called or created. */
  contract: Contract | null;
  call: Decoded | null;
  logs: Log[];
  tokenTransfers: TokenTransfer[];
  tokens: Record<string, TokenInfo>;
}

export interface TransferPage {
  transfers: TokenTransfer[];
  next: string | null;
  tokens?: Record<string, TokenInfo>;
}

export interface TokenDetails {
  address: string;
  standard: TokenTransfer['standard'];
  info: TokenInfo | null;
  contract: Contract | null;
  /** The largest holders, at most fifty. */
  holders: { holder: string; tokenId: string | null; balance: string }[];
  /** All holders now; an ERC-1155 holder counts once per token id. */
  holderCount: number;
}

/** What an address holds of each token, with what the tokens say about themselves. */
export interface TokenBalances {
  balances: { token: string; standard: TokenTransfer['standard']; tokenId: string | null; balance: string }[];
  tokens: Record<string, TokenInfo>;
}

/** A function of a verified contract; `signature` tells overloads apart. */
/** A place in a verified contract's sources. */
export interface SourceLine {
  path: string;
  line: number;
}

export interface ContractFunction {
  name: string;
  signature: string;
  stateMutability: 'pure' | 'view' | 'nonpayable' | 'payable';
  inputs: { name: string; type: string }[];
  outputs: { name: string; type: string }[];
  /** Where it is defined, when the build left a source map. */
  source?: SourceLine | null;
}

export interface ContractFunctions {
  reads: ContractFunction[];
  writes: ContractFunction[];
}

/** The answer of a reading call; on failure the error and, when known, the decoded revert. */
export interface ReadResult {
  outputs: Decoded['args'];
}

/** What a writing function would do; nothing was sent. */
export interface TestRun {
  success: boolean;
  /** Empty when it would fail; the trace then says why. */
  outputs: Decoded['args'];
  trace: CallFrame;
}

/** How a contract came to be: by a transaction, or by another contract during one. */
export interface ContractCreation {
  address: string;
  blockNumber: string;
  transactionHash: string;
  creator: string;
  direct: boolean;
}

export interface AddressDetails {
  address: string;
  /** Null when the node could not be asked. */
  account: Account | null;
  contract: Contract | null;
  /** Null for accounts and for contracts created before the indexed blocks. */
  creation: ContractCreation | null;
  /** Set when the address is a token that moved. */
  tokenStandard: TokenTransfer['standard'] | null;
  transactions: Transaction[];
  /** Pass as `before` to get the next page; null on the last page. */
  next: string | null;
}

/**
 * The JSON body of an answer. Errors that are no JSON, e.g. from a proxy or the host check, are told by status and
 * the start of their text instead of failing to parse.
 */
async function bodyOf(response: Response): Promise<Record<string, unknown>> {
  if (/^application\/json\b/i.test(response.headers.get('content-type') ?? '')) return (await response.json()) as Record<string, unknown>;
  const text = (await response.text()).replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 120);
  throw new Error([`${response.status} ${response.statusText}`.trim(), text].filter(Boolean).join(': '));
}

export async function getJson<T>(path: string): Promise<T> {
  const response = await fetch(path);
  const body = await bodyOf(response);
  if (!response.ok) throw new Error(typeof body['error'] === 'string' ? body['error'] : `${response.status} ${response.statusText}`);
  return body as T;
}

/** An API error with the rest of its body, e.g. a decoded revert. */
export class ApiError extends Error {
  readonly body: Record<string, unknown>;
  constructor(message: string, body: Record<string, unknown>) {
    super(message);
    this.body = body;
  }
}

export async function postJson<T>(path: string, body: string, headers: Record<string, string> = {}): Promise<T> {
  const response = await fetch(path, { method: 'POST', body, headers: { 'content-type': 'application/json', ...headers } });
  const answer = await bodyOf(response);
  if (!response.ok) throw new ApiError(typeof answer['error'] === 'string' ? answer['error'] : `${response.status} ${response.statusText}`, answer);
  return answer as T;
}

/** The message of an error, whatever was thrown. */
export const messageOf = (error: unknown) => (error instanceof Error ? error.message : String(error));

export type Loaded<T> = { state: 'loading' } | { state: 'error'; message: string } | { state: 'done'; data: T };

/** Loads `path` and loads again whenever it changes. */
export function useJson<T>(path: string | null): Loaded<T> {
  const [loaded, setLoaded] = useState<Loaded<T>>({ state: 'loading' });
  useEffect(() => {
    if (!path) return;
    let current = true;
    setLoaded({ state: 'loading' });
    getJson<T>(path)
      .then((data) => current && setLoaded({ state: 'done', data }))
      .catch((error: unknown) =>
        current && setLoaded({ state: 'error', message: messageOf(error) })
      );
    return () => {
      current = false;
    };
  }, [path]);
  return loaded;
}
