import type { BlockHeader, CodeRange, EvmArtifact, EvmContractCreation, EvmLog, EvmTokenTransfer, EvmTransaction, StorageLayout, TokenStandard } from '../../core/index.ts';

/** Rows as Postgres returns them, and how they become the core's types. */

export interface TransferRow {
  chain_id: string;
  block_number: bigint;
  log_index: number;
  batch_index: number;
  transaction_hash: string;
  token: string;
  standard: string;
  from_address: string;
  to_address: string;
  value: string;
  token_id: string | null;
}

export interface CreationRow {
  chain_id: string;
  address: string;
  block_number: bigint;
  transaction_hash: string;
  creator: string;
  direct: boolean;
}

export interface ArtifactRow {
  id: string;
  name: string;
  source_path: string;
  compiler: string | null;
  abi: string;
  runtime_code: string;
  masked_ranges: string;
  storage_layout: string | null;
}

export interface BlockRow {
  chain_id: string;
  number: bigint;
  hash: string;
  parent_hash: string;
  timestamp: bigint;
  transaction_count: number;
}

export interface TransactionRow {
  chain_id: string;
  hash: string;
  block_number: bigint;
  tx_index: number;
  from_address: string;
  to_address: string | null;
  created_contract: string | null;
  value: string;
  nonce: bigint;
  input: string;
  status: string;
  gas_used: string;
  gas_price: string;
}

export interface LogRow {
  chain_id: string;
  block_number: bigint;
  log_index: number;
  transaction_hash: string;
  address: string;
  topic0: string | null;
  topic1: string | null;
  topic2: string | null;
  topic3: string | null;
  data: string;
}

export function toBlock(row: BlockRow): BlockHeader {
  return {
    chainId: row.chain_id,
    number: row.number,
    hash: row.hash,
    parentHash: row.parent_hash,
    timestamp: Number(row.timestamp),
    transactionCount: row.transaction_count
  };
}

export function toTransaction(row: TransactionRow): EvmTransaction {
  return {
    chainId: row.chain_id,
    hash: row.hash,
    blockNumber: row.block_number,
    index: row.tx_index,
    from: row.from_address,
    to: row.to_address,
    createdContract: row.created_contract,
    value: BigInt(row.value),
    nonce: Number(row.nonce),
    input: row.input,
    status: row.status === 'success' ? 'success' : 'reverted',
    gasUsed: BigInt(row.gas_used),
    gasPrice: BigInt(row.gas_price)
  };
}

export function toLog(row: LogRow): EvmLog {
  return {
    chainId: row.chain_id,
    blockNumber: row.block_number,
    index: row.log_index,
    transactionHash: row.transaction_hash,
    address: row.address,
    topics: [row.topic0, row.topic1, row.topic2, row.topic3].filter((topic) => topic !== null),
    data: row.data
  };
}

export function toTransfer(row: TransferRow): EvmTokenTransfer {
  return {
    chainId: row.chain_id,
    blockNumber: row.block_number,
    logIndex: row.log_index,
    batchIndex: row.batch_index,
    transactionHash: row.transaction_hash,
    token: row.token,
    standard: row.standard as TokenStandard,
    from: row.from_address,
    to: row.to_address,
    value: BigInt(row.value),
    tokenId: row.token_id === null ? null : BigInt(row.token_id)
  };
}

export function toCreation(row: CreationRow): EvmContractCreation {
  return {
    chainId: row.chain_id,
    address: row.address,
    blockNumber: row.block_number,
    transactionHash: row.transaction_hash,
    creator: row.creator,
    direct: row.direct
  };
}

export function toArtifact(row: ArtifactRow): EvmArtifact {
  return {
    id: row.id,
    name: row.name,
    sourcePath: row.source_path,
    compiler: row.compiler,
    abi: JSON.parse(row.abi) as unknown[],
    runtimeCode: row.runtime_code,
    maskedRanges: JSON.parse(row.masked_ranges) as CodeRange[],
    storageLayout: row.storage_layout === null ? null : (JSON.parse(row.storage_layout) as StorageLayout)
  };
}
