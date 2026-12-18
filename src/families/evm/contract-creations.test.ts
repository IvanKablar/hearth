import { describe, expect, it } from 'vitest';
import type { EvmTransaction } from '../../core/index.ts';
import { contractCreationsOf, type BlockTrace } from './contract-creations.ts';

const SENDER = `0x${'a'.repeat(40)}`;
const FACTORY = `0x${'f'.repeat(40)}`;
const address = (digit: string) => `0x${digit.repeat(40)}`;
const hash = (digit: string) => `0x${digit.repeat(64)}`;

const tx = (digit: string, createdContract: string | null = null): EvmTransaction => ({
  chainId: 'anvil', hash: hash(digit), blockNumber: 7n, index: 0, from: SENDER, to: createdContract ? null : FACTORY,
  createdContract, value: 0n, nonce: 0, input: '0x', status: 'success', gasUsed: 1n, gasPrice: 1n
});

const trace = (txDigit: string, traceAddress: number[], fields: Partial<BlockTrace> = {}): BlockTrace => ({
  type: 'call', action: { from: SENDER }, result: {}, traceAddress, transactionHash: hash(txDigit), ...fields
});

const create = (txDigit: string, traceAddress: number[], created: string, error?: string): BlockTrace =>
  trace(txDigit, traceAddress, {
    type: 'create', action: { from: FACTORY }, result: error ? null : { address: created.toUpperCase().replace('0X', '0x') }, ...(error ? { error } : {})
  });

describe('contractCreationsOf', () => {
  it('takes the contracts that transactions create from their receipts', () => {
    expect(contractCreationsOf([tx('1', address('c'))], null)).toEqual([
      { chainId: 'anvil', address: address('c'), blockNumber: 7n, transactionHash: hash('1'), creator: SENDER, direct: true }
    ]);
  });

  it('finds contracts that contracts create in the traces, once', () => {
    const traces = [
      trace('2', []),
      create('2', [0], address('c')),
      create('2', [0, 1], address('d')),
      // The transaction's own creation, already known from the receipt.
      create('3', [], address('e'))
    ];

    expect(contractCreationsOf([tx('2'), tx('3', address('e'))], traces)).toEqual([
      expect.objectContaining({ address: address('e'), direct: true, creator: SENDER }),
      expect.objectContaining({ address: address('c'), direct: false, creator: FACTORY, transactionHash: hash('2') }),
      expect.objectContaining({ address: address('d'), direct: false, creator: FACTORY })
    ]);
  });

  it('leaves out creations that failed or were undone with an enclosing call', () => {
    const traces = [
      trace('2', []),
      create('2', [0], address('c'), 'Reverted'),
      // Succeeded itself, but its caller failed afterwards.
      trace('2', [1], { error: 'Reverted' }),
      create('2', [1, 0], address('d')),
      // Next to the failed call, so it stays.
      create('2', [2], address('b'))
    ];

    expect(contractCreationsOf([tx('2')], traces).map((creation) => creation.address)).toEqual([address('b')]);
  });

  it('leaves out every creation of a failed transaction', () => {
    const traces = [trace('2', [], { error: 'Reverted' }), create('2', [0], address('c'))];

    expect(contractCreationsOf([tx('2')], traces)).toEqual([]);
  });
});
