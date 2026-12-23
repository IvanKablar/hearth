import type { ChainCapabilities, DevControls } from '../../../../core/index.ts';
import { EvmAdapter, type EvmAdapterOptions } from '../../evm-adapter.ts';
import { AnvilDevControls } from './anvil-dev-controls.ts';

/**
 * A local Anvil node: dev controls and traces, no reorgs, can restart from genesis.
 * Its traces cost nothing worth counting, so the indexer reads them for every block with transactions.
 */
export const ANVIL_CAPABILITIES: ChainCapabilities = {
  devControls: true,
  traces: true,
  blockTraces: true,
  opcodeTraces: true,
  chainEvents: true,
  finality: [],
  reorgs: false,
  resets: true
};

export class AnvilAdapter extends EvmAdapter {
  readonly dev: DevControls;

  constructor(id: string, rpcUrl: string, options: EvmAdapterOptions = {}) {
    super({ id, family: 'evm', name: `Anvil ${id}` }, ANVIL_CAPABILITIES, rpcUrl, options);
    this.dev = new AnvilDevControls((method, params) => this.request(method, params));
  }
}
