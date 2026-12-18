import { describe, expect, it } from 'vitest';
import { AnvilAdapter } from './anvil-adapter.ts';

describe('AnvilAdapter', () => {
  it('describes a local dev chain of the EVM family', () => {
    const adapter = new AnvilAdapter('local', 'http://127.0.0.1:1');

    expect(adapter.chain).toEqual({ id: 'local', family: 'evm', name: 'Anvil local' });
    expect(adapter.capabilities.devControls).toBe(true);
    expect(adapter.capabilities.resets).toBe(true);
    expect(adapter.capabilities.archiveState).toBe(false);
  });
});
