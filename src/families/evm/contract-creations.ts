import type { EvmContractCreation, EvmTransaction } from '../../core/index.ts';

/** One entry of `trace_block` (the trace API of Anvil, Reth, Erigon, Nethermind and Besu). */
export interface BlockTrace {
  type: string;
  action: { from?: string };
  result?: { address?: string } | null;
  error?: string;
  /** Position in the call tree of its transaction: `[]` is the transaction itself, `[0, 2]` the third call of its first call. */
  traceAddress: number[];
  transactionHash?: string;
  blockHash?: string;
}

const lower = (hex: string) => hex.toLowerCase();

/** Whether `path` lies inside the call at `prefix`, or is that call. */
const within = (path: readonly number[], prefix: readonly number[]) =>
  prefix.length <= path.length && prefix.every((step, i) => path[i] === step);

/**
 * The contracts created in a block. Transactions that create a contract name it in their receipt.
 * Contracts that contracts create show up only in the block's traces; without traces they are missing.
 * A creation whose own call or any enclosing call failed is undone with it and is left out.
 */
export function contractCreationsOf(
  transactions: readonly EvmTransaction[],
  traces: readonly BlockTrace[] | null
): EvmContractCreation[] {
  const creations: EvmContractCreation[] = transactions.flatMap((tx) =>
    tx.createdContract
      ? [{ chainId: tx.chainId, address: tx.createdContract, blockNumber: tx.blockNumber, transactionHash: tx.hash, creator: tx.from, direct: true }]
      : []
  );
  if (!traces) return creations;

  const byHash = new Map(transactions.map((tx) => [tx.hash, tx]));
  const failed = new Map<string, number[][]>();
  for (const trace of traces) {
    if (!trace.error || !trace.transactionHash) continue;
    const hash = lower(trace.transactionHash);
    failed.set(hash, [...(failed.get(hash) ?? []), trace.traceAddress]);
  }

  for (const trace of traces) {
    // The transaction's own creation is already known from its receipt.
    if (trace.type !== 'create' || trace.traceAddress.length === 0) continue;
    const address = trace.result?.address;
    const tx = trace.transactionHash ? byHash.get(lower(trace.transactionHash)) : undefined;
    if (!address || !tx || !trace.action.from) continue;
    if ((failed.get(tx.hash) ?? []).some((path) => within(trace.traceAddress, path))) continue;
    creations.push({
      chainId: tx.chainId,
      address: lower(address),
      blockNumber: tx.blockNumber,
      transactionHash: tx.hash,
      creator: lower(trace.action.from),
      direct: false
    });
  }
  return creations;
}
