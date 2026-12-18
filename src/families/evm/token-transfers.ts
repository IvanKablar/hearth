import { decodeAbiParameters, toEventSelector } from 'viem';
import type { EvmLog, EvmTokenTransfer } from '../../core/index.ts';

/** ERC-20 and ERC-721 share this event; ERC-721 indexes the token id as a fourth topic. */
export const TRANSFER = toEventSelector('Transfer(address,address,uint256)');
export const TRANSFER_SINGLE = toEventSelector('TransferSingle(address,address,address,uint256,uint256)');
export const TRANSFER_BATCH = toEventSelector('TransferBatch(address,address,address,uint256[],uint256[])');

/** An address from an indexed topic: the last 20 of its 32 bytes. */
const topicAddress = (topic: string) => `0x${topic.slice(26)}`.toLowerCase();

/**
 * The token movements among the logs of a block. Recognised by event signature and
 * topic count, like other explorers do; a log that only looks like a transfer but cannot
 * be decoded is skipped.
 */
export function tokenTransfersOf(logs: readonly EvmLog[]): EvmTokenTransfer[] {
  const transfers: EvmTokenTransfer[] = [];
  for (const log of logs) {
    const base = {
      chainId: log.chainId,
      blockNumber: log.blockNumber,
      logIndex: log.index,
      transactionHash: log.transactionHash,
      token: log.address
    };
    const [signature, a, b, c] = log.topics;
    try {
      if (signature === TRANSFER && log.topics.length === 3 && a && b) {
        const [value] = decodeAbiParameters([{ type: 'uint256' }], log.data as `0x${string}`);
        transfers.push({ ...base, batchIndex: 0, standard: 'ERC-20', from: topicAddress(a), to: topicAddress(b), value, tokenId: null });
      } else if (signature === TRANSFER && log.topics.length === 4 && a && b && c) {
        transfers.push({
          ...base, batchIndex: 0, standard: 'ERC-721', from: topicAddress(a), to: topicAddress(b), value: 1n, tokenId: BigInt(c)
        });
      } else if (signature === TRANSFER_SINGLE && log.topics.length === 4 && b && c) {
        const [id, value] = decodeAbiParameters([{ type: 'uint256' }, { type: 'uint256' }], log.data as `0x${string}`);
        transfers.push({ ...base, batchIndex: 0, standard: 'ERC-1155', from: topicAddress(b), to: topicAddress(c), value, tokenId: id });
      } else if (signature === TRANSFER_BATCH && log.topics.length === 4 && b && c) {
        const [ids, values] = decodeAbiParameters([{ type: 'uint256[]' }, { type: 'uint256[]' }], log.data as `0x${string}`);
        if (ids.length !== values.length) continue;
        ids.forEach((id, i) => {
          transfers.push({
            ...base, batchIndex: i, standard: 'ERC-1155', from: topicAddress(b), to: topicAddress(c), value: values[i]!, tokenId: id
          });
        });
      }
    } catch {
      // Same signature, other layout: not a standard token transfer.
    }
  }
  return transfers;
}
