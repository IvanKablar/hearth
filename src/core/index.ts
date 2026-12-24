/**
 * Core of Hearth: the chain-independent model and the interfaces every chain
 * family implements. The core knows no chain family, adapter or server code.
 * The data model of each family sits next to it (evm.ts) because storage,
 * server and UI need it, while only that family's adapters produce it.
 */

import type {
  EvmAccount,
  EvmArtifact,
  EvmCallFrame,
  EvmContractCreation,
  EvmEmittedEvent,
  EvmFunctionGas,
  EvmLog,
  EvmStep,
  EvmTimedLog,
  EvmTokenBalance,
  EvmTokenHolder,
  EvmTokenInfo,
  EvmTokenTransfer,
  EvmTransaction,
  EvmUnverifiedContract,
  EvmVerifiedContract,
  TokenStandard,
  VerificationMatch
} from './evm.ts';

export type * from './evm.ts';

/** Chain families with a data model of their own. */
export type ChainFamily = 'evm' | 'svm';

/** What a chain offers. The core and the UI only show what a chain supports. */
export interface ChainCapabilities {
  /** Dev controls such as mining, time travel and snapshots (local dev chains). */
  readonly devControls: boolean;
  /** Call traces of transactions. */
  readonly traces: boolean;
  /**
   * The call traces of a whole block in one call. The indexer uses them to find contracts that
   * contracts create, at one more call per block with transactions. Cheap on a local node; on
   * public chains only nodes with a trace API answer it, which costs, so it stays off there by default.
   */
  readonly blockTraces: boolean;
  /**
   * The events of all contracts on one live page. Anvil only: on a real chain far too many arrive
   * to be read, and finding out which contracts emitted what would search all its logs.
   */
  readonly chainEvents: boolean;
  /**
   * The steps of a transaction or call on opcode level, for the source line a revert came from. Cheap on a local
   * node; on public chains a long transaction gives megabytes, so it stays off there by default.
   */
  readonly opcodeTraces: boolean;
  /** Finality levels the chain reports, e.g. `finalized`; empty when it has none. */
  readonly finality: readonly string[];
  /** Blocks can be replaced by a reorg. */
  readonly reorgs: boolean;
  /** The whole chain can start again from genesis (local dev chains). */
  readonly resets: boolean;
}

/** A chain Hearth reads. */
export interface ChainRef {
  /** Hearth's id of the chain, e.g. `anvil-local`. */
  readonly id: string;
  readonly family: ChainFamily;
  readonly name: string;
}

/** A block (EVM) or slot (SVM) as far as every family has it. */
export interface BlockHeader {
  readonly chainId: string;
  readonly number: bigint;
  readonly hash: string;
  readonly parentHash: string;
  /** Unix time in seconds. */
  readonly timestamp: number;
  readonly transactionCount: number;
}

/** An EVM block with its transactions and the logs of their receipts. */
export interface EvmBlockData {
  readonly family: 'evm';
  readonly header: BlockHeader;
  readonly transactions: readonly EvmTransaction[];
  readonly logs: readonly EvmLog[];
  /** Token movements read from the standard events among the logs. */
  readonly tokenTransfers: readonly EvmTokenTransfer[];
  /**
   * Contracts created in the block. Those of transactions come from the receipts; those that
   * contracts create only with `capabilities.blockTraces`.
   */
  readonly contractCreations: readonly EvmContractCreation[];
}

/** A block with everything the indexer stores for it. Each family adds its own shape here. */
export type BlockData = EvmBlockData;

/** The current state of an account, read live from the node and never stored. */
export type Account = EvmAccount;

/** A call against the latest state that sends no transaction (`eth_call`). */
export interface CallRequest {
  readonly to: string;
  /** Call data as hex. */
  readonly data: string;
  /** The caller; the node's default when left out. */
  readonly from?: string;
  /** In wei. */
  readonly value?: bigint;
  /** The block time the call sees, in unix seconds; the latest block's when left out. Ask `callsAtOtherTimes` first. */
  readonly timestamp?: number;
}

/** What a call returned, or why it failed. */
export interface CallResult {
  readonly success: boolean;
  /** Return data when it succeeded; revert data when it failed; null when the node sent none. */
  readonly output: string | null;
  /** The node's message when it failed, e.g. `execution reverted`. */
  readonly error: string | null;
}

/** A transaction a dev chain sends on behalf of an address, without its key. */
export interface DevTransaction {
  readonly from: string;
  readonly to: string;
  /** Call data as hex. */
  readonly data: string;
  /** In wei. */
  readonly value?: bigint;
}

/**
 * Controls of a local dev chain such as Anvil; only on chains with `capabilities.devControls`.
 * They change the chain, so the server offers them only behind a token.
 */
export interface DevControls {
  /** Number, hash and time (unix seconds) of the latest block. */
  latest(): Promise<{ readonly number: bigint; readonly hash: string; readonly timestamp: number }>;
  /** Mines empty blocks. */
  mine(blocks: number): Promise<void>;
  /**
   * Sets the clock to the unix time and mines a block there. Earlier than the latest block is allowed:
   * the chain keeps its state and its block times then run backwards.
   */
  setTime(timestamp: number): Promise<void>;
  /** Saves the whole state of the chain; the id leads back to it. */
  snapshot(): Promise<string>;
  /** Goes back to a snapshot: state, blocks and time as they were; later snapshots are gone. False when unknown. */
  revert(id: string): Promise<boolean>;
  /** Sets the ether balance of an address, in wei. */
  setBalance(address: string, wei: bigint): Promise<void>;
  /** The accounts the node signs for. */
  accounts(): Promise<string[]>;
  /** Sends a transaction from one of the accounts or, impersonated, from any address; returns its hash. */
  send(transaction: DevTransaction): Promise<string>;
}

/** Reads one chain. Each chain family brings its own implementation. */
export interface ChainAdapter {
  readonly chain: ChainRef;
  readonly capabilities: ChainCapabilities;
  headNumber(): Promise<bigint>;
  /** The block header with this number, or null when the chain has none (yet). */
  block(number: bigint): Promise<BlockHeader | null>;
  /** The block with its transactions and logs, or null when the chain has none (yet). */
  blockData(number: bigint): Promise<BlockData | null>;
  /** The account as it is now. Only the latest state, so it works without an archive node. */
  account(address: string): Promise<Account>;
  /** The code deployed at the address now; `0x` when there is none. */
  code(address: string): Promise<string>;
  /** Name, symbol and decimals of a token contract, asked now. */
  tokenInfo(address: string): Promise<EvmTokenInfo>;
  /** The call tree of a transaction; only when `capabilities.traces` is set. Null when the node does not know it. */
  trace(hash: string): Promise<EvmCallFrame | null>;
  /** Runs a call against the latest state without sending a transaction. A revert is a result, not an error. */
  call(request: CallRequest): Promise<CallResult>;
  /** The call tree of such a call; only when `capabilities.traces` is set. */
  traceCall(request: CallRequest): Promise<EvmCallFrame>;
  /** The opcode steps of a transaction; only when `capabilities.opcodeTraces` is set. Null when the node gives none. */
  steps(hash: string): Promise<readonly EvmStep[] | null>;
  /** The opcode steps of a call against the latest state; only when `capabilities.opcodeTraces` is set. */
  stepsOfCall(request: CallRequest): Promise<readonly EvmStep[]>;
  /** Whether the node really uses `timestamp`: some ignore it and would answer as of now. */
  callsAtOtherTimes(): Promise<boolean>;
  /** The 32-byte word in a storage slot of the address now, as hex. */
  storageAt(address: string, slot: bigint): Promise<string>;
  /** Present exactly when `capabilities.devControls` is set. */
  readonly dev?: DevControls;
}

/** How far the indexer has read a chain: the last stored block. */
export interface ChainCursor {
  readonly number: bigint;
  readonly hash: string;
}

/** Blocks `from` to `to`, both included. */
export interface BlockRange {
  readonly from: bigint;
  readonly to: bigint;
}

/** Where a transaction sits in the chain. A page of transactions continues before such a position. */
export interface TransactionPosition {
  readonly blockNumber: bigint;
  readonly index: number;
}

/** Where a contract sits in a list of contracts by last activity. A page continues before such a position. */
export interface ContractPosition {
  readonly lastBlock: bigint;
  readonly address: string;
}

/** Where a log sits in the chain. A page of logs continues before such a position. */
export interface LogPosition {
  readonly blockNumber: bigint;
  readonly index: number;
}

/** Which logs of a chain are wanted; all of them when left out. */
export interface LogFilter {
  /** The contract that emitted them. */
  readonly address?: string;
  /** The events, by first topic; an empty list finds nothing. */
  readonly topics?: readonly string[];
}

/** Where a token transfer sits in the chain. A page of transfers continues before such a position. */
export interface TransferPosition {
  readonly blockNumber: bigint;
  readonly logIndex: number;
  readonly batchIndex: number;
}

/** Stores what the indexer reads and answers the explorer's questions. */
export interface Storage {
  cursor(chainId: string): Promise<ChainCursor | null>;
  /** Stores consecutive blocks with their transactions and logs and moves the cursor to the last one. */
  saveBlocks(chainId: string, blocks: readonly BlockData[]): Promise<void>;
  /** Deletes everything stored for the chain, e.g. after the chain was reset. */
  clearChain(chainId: string): Promise<void>;
  /**
   * Forgets the stored blocks above `number` with all that came with them, e.g. after a reorg replaced them, and the
   * verifications of contracts created there; the cursor moves back to block `number`, which must be stored.
   */
  rewindTo(chainId: string, number: bigint): Promise<void>;
  /** The newest blocks, newest first. */
  latestBlocks(chainId: string, limit: number): Promise<BlockHeader[]>;
  /** The number of the oldest stored block, or null before any block was stored. */
  firstBlock(chainId: string): Promise<bigint | null>;
  block(chainId: string, number: bigint): Promise<BlockHeader | null>;
  blockByHash(chainId: string, hash: string): Promise<BlockHeader | null>;
  /** The transactions of a block in block order. */
  blockTransactions(chainId: string, number: bigint): Promise<EvmTransaction[]>;
  /** The newest transactions, newest first. */
  latestTransactions(chainId: string, limit: number): Promise<EvmTransaction[]>;
  transaction(chainId: string, hash: string): Promise<EvmTransaction | null>;
  /** The logs of a transaction in log order. */
  transactionLogs(chainId: string, hash: string): Promise<EvmLog[]>;
  /** The logs the address emitted, newest first; with `before`, the page continues after the previous one. */
  addressLogs(chainId: string, address: string, limit: number, before?: LogPosition): Promise<EvmLog[]>;
  /** The logs of all contracts, newest first; with `before`, the page continues after the previous one. */
  chainLogs(chainId: string, limit: number, filter?: LogFilter, before?: LogPosition): Promise<EvmTimedLog[]>;
  /** Which contract emitted which events. Searches all logs of the chain; only for `capabilities.chainEvents`. */
  emittedEvents(chainId: string): Promise<EvmEmittedEvent[]>;
  /**
   * Transactions sent by, sent to or creating the address (directly or through a contract), newest first.
   * With `before`, the page continues after the last transaction of the previous page.
   */
  addressTransactions(
    chainId: string,
    address: string,
    limit: number,
    before?: TransactionPosition
  ): Promise<EvmTransaction[]>;
  /** Gas per called function of transactions sent straight to the address, most called first. Calls from contracts are not counted. */
  functionGas(chainId: string, address: string): Promise<EvmFunctionGas[]>;
  /** Addresses of the contracts created on the chain, oldest first; with `blocks`, only those created in that range. */
  createdContracts(chainId: string, blocks?: BlockRange): Promise<string[]>;
  /** How the contract at the address was created, or null when no stored block created it. */
  contractCreation(chainId: string, address: string): Promise<EvmContractCreation | null>;
  /** How these contracts were created, as far as stored blocks created them. */
  contractCreations(chainId: string, addresses: readonly string[]): Promise<EvmContractCreation[]>;
  /**
   * Contracts seen in the stored blocks that are not verified: created there or, with `events`, emitting events there.
   * Most recently active first; with `before`, the page continues after the previous one. Searching all logs is only
   * for `capabilities.chainEvents`.
   */
  unverifiedContracts(chainId: string, limit: number, options: { events: boolean; before?: ContractPosition }): Promise<EvmUnverifiedContract[]>;

  /** Token transfers of a transaction in log order. */
  transactionTokenTransfers(chainId: string, hash: string): Promise<EvmTokenTransfer[]>;
  /** Token transfers from or to the address, newest first. */
  addressTokenTransfers(
    chainId: string,
    address: string,
    limit: number,
    before?: TransferPosition
  ): Promise<EvmTokenTransfer[]>;
  /** Transfers of one token, newest first. */
  tokenTransfers(chainId: string, token: string, limit: number, before?: TransferPosition): Promise<EvmTokenTransfer[]>;
  /** The standard of a token as seen in its transfers; null when it never moved. */
  tokenStandard(chainId: string, token: string): Promise<TokenStandard | null>;
  /** Current holders computed from all transfers, largest first; the zero address is left out. */
  tokenHolders(chainId: string, token: string, limit: number): Promise<EvmTokenHolder[]>;
  /** How many holders the token has now; an ERC-1155 holder counts once per token id held. */
  tokenHolderCount(chainId: string, token: string): Promise<number>;
  /** What the address holds now of every token it ever received, computed from all transfers. */
  addressTokenBalances(chainId: string, address: string): Promise<EvmTokenBalance[]>;

  /** Stores compiled contracts; an artifact with the same id is replaced. */
  saveArtifacts(artifacts: readonly EvmArtifact[]): Promise<void>;
  artifacts(): Promise<EvmArtifact[]>;
  saveVerifiedContract(chainId: string, address: string, artifactId: string, match: VerificationMatch): Promise<void>;
  verifiedContract(chainId: string, address: string): Promise<EvmVerifiedContract | null>;
  /** The verified contracts among the addresses, or all verified contracts of the chain without addresses. */
  verifiedContracts(chainId: string, addresses?: readonly string[]): Promise<EvmVerifiedContract[]>;
}

/** What the indexer reports, e.g. to the live updates. */
export type ChainEvent =
  | { readonly type: 'blocks'; readonly chainId: string; readonly blocks: readonly BlockHeader[] }
  | { readonly type: 'reset'; readonly chainId: string }
  /** Contracts were verified, so what they did can now be named. */
  | { readonly type: 'verified'; readonly chainId: string };
