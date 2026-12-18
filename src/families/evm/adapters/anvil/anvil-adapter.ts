import type { ChainCapabilities } from '../../../../core/index.ts';
import { EvmAdapter } from '../../evm-adapter.ts';

/**
 * A local Anvil node: dev controls and traces, no archive state, no reorgs, can restart from genesis.
 * Its traces cost nothing worth counting, so the indexer reads them for every block with transactions.
 */
export const ANVIL_CAPABILITIES: ChainCapabilities = {
  devControls: true,
  traces: true,
  blockTraces: true,
  archiveState: false,
  finality: [],
  reorgs: false,
  resets: true
};

export class AnvilAdapter extends EvmAdapter {
  constructor(id: string, rpcUrl: string) {
    super({ id, family: 'evm', name: `Anvil ${id}` }, ANVIL_CAPABILITIES, rpcUrl);
  }
}
