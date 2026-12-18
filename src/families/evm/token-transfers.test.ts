import { encodeAbiParameters, encodeEventTopics, parseAbi } from 'viem';
import { describe, expect, it } from 'vitest';
import type { EvmLog } from '../../core/index.ts';
import { tokenTransfersOf } from './token-transfers.ts';

const A = `0x${'a'.repeat(40)}` as const;
const B = `0x${'b'.repeat(40)}` as const;
const OPERATOR = `0x${'e'.repeat(40)}` as const;
const TOKEN = `0x${'c'.repeat(40)}`;

const ABI = parseAbi([
  'event Transfer(address indexed from, address indexed to, uint256 value)',
  'event TransferSingle(address indexed operator, address indexed from, address indexed to, uint256 id, uint256 value)',
  'event TransferBatch(address indexed operator, address indexed from, address indexed to, uint256[] ids, uint256[] values)'
]);
const NFT_ABI = parseAbi(['event Transfer(address indexed from, address indexed to, uint256 indexed tokenId)']);

const log = (topics: readonly unknown[], data: string, index = 0): EvmLog => ({
  chainId: 'c', blockNumber: 7n, index, transactionHash: '0xt', address: TOKEN, topics: topics as string[], data
});

describe('tokenTransfersOf', () => {
  it('reads an ERC-20 transfer: three topics, the amount in the data', () => {
    const transfers = tokenTransfersOf([
      log(encodeEventTopics({ abi: ABI, eventName: 'Transfer', args: { from: A, to: B } }), encodeAbiParameters([{ type: 'uint256' }], [10n ** 30n]))
    ]);

    expect(transfers).toEqual([{
      chainId: 'c', blockNumber: 7n, logIndex: 0, batchIndex: 0, transactionHash: '0xt', token: TOKEN,
      standard: 'ERC-20', from: A, to: B, value: 10n ** 30n, tokenId: null
    }]);
  });

  it('reads an ERC-721 transfer: the token id as fourth topic', () => {
    const [transfer] = tokenTransfersOf([log(encodeEventTopics({ abi: NFT_ABI, eventName: 'Transfer', args: { from: A, to: B, tokenId: 42n } }), '0x')]);

    expect(transfer).toMatchObject({ standard: 'ERC-721', from: A, to: B, value: 1n, tokenId: 42n });
  });

  it('reads ERC-1155 single and batch transfers, one entry per token id', () => {
    const transfers = tokenTransfersOf([
      log(
        encodeEventTopics({ abi: ABI, eventName: 'TransferSingle', args: { operator: OPERATOR, from: A, to: B } }),
        encodeAbiParameters([{ type: 'uint256' }, { type: 'uint256' }], [1n, 5n]),
        0
      ),
      log(
        encodeEventTopics({ abi: ABI, eventName: 'TransferBatch', args: { operator: OPERATOR, from: A, to: B } }),
        encodeAbiParameters([{ type: 'uint256[]' }, { type: 'uint256[]' }], [[2n, 3n], [20n, 30n]]),
        1
      )
    ]);

    expect(transfers.map((t) => [t.standard, t.logIndex, t.batchIndex, t.from, t.to, t.tokenId, t.value])).toEqual([
      ['ERC-1155', 0, 0, A, B, 1n, 5n],
      ['ERC-1155', 1, 0, A, B, 2n, 20n],
      ['ERC-1155', 1, 1, A, B, 3n, 30n]
    ]);
  });

  it('skips logs that only look like transfers', () => {
    const topics = encodeEventTopics({ abi: ABI, eventName: 'Transfer', args: { from: A, to: B } });

    expect(tokenTransfersOf([
      log(topics, '0x'), // no amount
      log([topics[0]], '0x'), // nothing indexed
      log(['0x1234'], '0x')
    ])).toEqual([]);
  });
});
