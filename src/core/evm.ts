/**
 * Data model of the EVM family. It lives in the core because the storage, the
 * server and the UI need it, while only the EVM adapters produce it.
 * Addresses and hashes are lowercase hex.
 */

export interface EvmTransaction {
  readonly chainId: string;
  readonly hash: string;
  readonly blockNumber: bigint;
  /** Position in the block. */
  readonly index: number;
  readonly from: string;
  /** Null when the transaction creates a contract. */
  readonly to: string | null;
  /** The contract this transaction created, if any. */
  readonly createdContract: string | null;
  /** In wei. */
  readonly value: bigint;
  readonly nonce: number;
  /** Call data as hex; its first four bytes select the called function. */
  readonly input: string;
  readonly status: 'success' | 'reverted';
  readonly gasUsed: bigint;
  /** The price paid per gas, in wei. */
  readonly gasPrice: bigint;
}

export interface EvmLog {
  readonly chainId: string;
  readonly blockNumber: bigint;
  /** Position in the block, counted over all its transactions. */
  readonly index: number;
  readonly transactionHash: string;
  /** The contract that emitted the log. */
  readonly address: string;
  readonly topics: readonly string[];
  readonly data: string;
}

/** A log with the time of its block. */
export interface EvmTimedLog extends EvmLog {
  /** Unix time in seconds. */
  readonly timestamp: number;
}

/** An event a contract emitted at least once. */
export interface EvmEmittedEvent {
  readonly address: string;
  /** The first topic, which names the event; null for anonymous ones. */
  readonly topic0: string | null;
}

export interface EvmAccount {
  readonly address: string;
  /** In wei. */
  readonly balance: bigint;
  /** Number of transactions sent. */
  readonly nonce: number;
  /** Whether code is deployed at the address. */
  readonly isContract: boolean;
}

/** A contract created by a transaction, or by a contract during a transaction (e.g. a factory). */
export interface EvmContractCreation {
  readonly chainId: string;
  readonly address: string;
  readonly blockNumber: bigint;
  readonly transactionHash: string;
  /** The account that sent the creating transaction, or the contract that created it. */
  readonly creator: string;
  /** Created by the transaction itself rather than by a contract it called. */
  readonly direct: boolean;
}

/** A contract seen in the stored blocks that is not verified, with the last stored block it was active in. */
export interface EvmUnverifiedContract {
  readonly address: string;
  /** The last stored block in which it was created or emitted an event. */
  readonly lastBlock: bigint;
  /** Created in the stored blocks; otherwise only seen emitting events. */
  readonly created: boolean;
}

export type TokenStandard = 'ERC-20' | 'ERC-721' | 'ERC-1155';

/** A token movement read from a standard Transfer, TransferSingle or TransferBatch log. */
export interface EvmTokenTransfer {
  readonly chainId: string;
  readonly blockNumber: bigint;
  /** The log the transfer comes from. */
  readonly logIndex: number;
  /** Position inside an ERC-1155 batch; 0 for all other transfers. */
  readonly batchIndex: number;
  readonly transactionHash: string;
  /** The token contract. */
  readonly token: string;
  readonly standard: TokenStandard;
  /** The zero address when tokens are minted. */
  readonly from: string;
  /** The zero address when tokens are burnt. */
  readonly to: string;
  /** Amount in the token's smallest unit; 1 for ERC-721. */
  readonly value: bigint;
  /** The token id for ERC-721 and ERC-1155; null for ERC-20. */
  readonly tokenId: bigint | null;
}

/** Holdings of one holder, computed from the stored transfers. */
export interface EvmTokenHolder {
  readonly holder: string;
  /** ERC-1155: the token id held; null for ERC-20 and ERC-721. */
  readonly tokenId: bigint | null;
  /** ERC-20 and ERC-1155: amount held; ERC-721: number of tokens held. */
  readonly balance: bigint;
}

/** What one address holds of one token, computed from the stored transfers. */
export interface EvmTokenBalance {
  readonly token: string;
  readonly standard: TokenStandard;
  /** ERC-1155: the token id held; null for ERC-20 and ERC-721. */
  readonly tokenId: bigint | null;
  /** ERC-20 and ERC-1155: amount held; ERC-721: number of tokens held. */
  readonly balance: bigint;
}

/** Gas of the transactions that called one function of a contract directly, computed from the stored transactions. */
export interface EvmFunctionGas {
  /** The first four bytes of the call data, e.g. `0xa9059cbb`; `0x` for calls without data. */
  readonly selector: string;
  readonly calls: number;
  /** Calls that reverted, counted in `calls` too. */
  readonly reverted: number;
  readonly totalGas: bigint;
  readonly maxGas: bigint;
}

/** Name, symbol and decimals as the token contract reports them now; null when it has none. */
export interface EvmTokenInfo {
  readonly address: string;
  readonly name: string | null;
  readonly symbol: string | null;
  readonly decimals: number | null;
}

/** One call of a transaction's call tree, as the node traced it. */
export interface EvmCallFrame {
  /** CALL, STATICCALL, DELEGATECALL, CREATE, CREATE2, … */
  readonly type: string;
  readonly from: string;
  readonly to: string | null;
  readonly value: bigint;
  readonly gasUsed: bigint;
  readonly input: string;
  readonly output: string | null;
  /** Why the call failed, e.g. `execution reverted`; null when it succeeded. */
  readonly error: string | null;
  readonly calls: readonly EvmCallFrame[];
}

/** A byte range of contract code that differs between deployments: immutables and linked libraries. */
export interface CodeRange {
  readonly start: number;
  readonly length: number;
}

/** Where solc keeps a contract's state variables (its `storageLayout` output). */
export interface StorageLayout {
  readonly storage: readonly StorageEntry[];
  /** Keyed by the type ids the entries name, e.g. `t_uint256`. */
  readonly types: Readonly<Record<string, StorageType>>;
}

export interface StorageEntry {
  readonly label: string;
  /** Slot number as a decimal string; relative to the struct for struct members. */
  readonly slot: string;
  /** Byte offset inside the slot, counted from the right. */
  readonly offset: number;
  readonly type: string;
}

export interface StorageType {
  readonly encoding: 'inplace' | 'mapping' | 'dynamic_array' | 'bytes';
  /** E.g. `uint256`, `struct Counter.State`, `mapping(address => uint256)`. */
  readonly label: string;
  /** Decimal string. */
  readonly numberOfBytes: string;
  readonly members?: readonly StorageEntry[];
  readonly base?: string;
}

/** A compiled contract from Foundry or Hardhat, the reference a deployed contract is verified against. */
export interface EvmArtifact {
  /** Source path, contract name and a hash of the code. */
  readonly id: string;
  readonly name: string;
  readonly sourcePath: string;
  /** Compiler version, when the artifact names it. */
  readonly compiler: string | null;
  /** The ABI as JSON. */
  readonly abi: readonly unknown[];
  /** Deployed (runtime) code as hex; may contain link placeholders inside the masked ranges. */
  readonly runtimeCode: string;
  /** Ranges that are left out when comparing code. */
  readonly maskedRanges: readonly CodeRange[];
  /** Null when the build did not ask solc for it (Foundry: `extra_output`; Hardhat: `outputSelection`). */
  readonly storageLayout: StorageLayout | null;
}

/** One step of a run on opcode level: where in the code it was, what it did, how deep in calls. */
export interface EvmStep {
  readonly pc: number;
  readonly op: string;
  /** 1 for the called contract itself, one more for each call below it. */
  readonly depth: number;
}

/** A place in a contract's sources. */
export interface EvmSourceLine {
  readonly path: string;
  /** From 1. */
  readonly line: number;
}

/** The sources a verified contract was built from, as far as the build left them at hand. */
export interface EvmSources {
  /** Path of the file that defines the contract. */
  readonly main: string;
  readonly files: readonly { readonly path: string; readonly content: string }[];
  /** Files the build used that cannot be shown, with the reason. */
  readonly missing: readonly { readonly path: string; readonly reason: string }[];
}

/**
 * `full`: the deployed code equals the artifact, metadata included, so it was built from the same sources.
 * `partial`: equal except for the metadata hash, e.g. other comments or file paths.
 */
export type VerificationMatch = 'full' | 'partial';

export interface EvmVerifiedContract {
  readonly chainId: string;
  readonly address: string;
  readonly match: VerificationMatch;
  readonly artifact: EvmArtifact;
}
