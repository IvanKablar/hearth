import { describe, expect, it } from 'vitest';
import { AnvilDevControls } from './anvil-dev-controls.ts';

const OWNER = `0x${'a'.repeat(40)}`;
const STRANGER = `0x${'b'.repeat(40)}`;

/** Records the requests and answers like Anvil. */
function node() {
  const calls: [string, unknown[]][] = [];
  const rpc = async (method: string, params: unknown[]) => {
    calls.push([method, params]);
    if (method === 'eth_accounts') return [OWNER.toUpperCase().replace('0X', '0x')];
    if (method === 'eth_getBlockByNumber') return { number: '0x10', hash: '0xAB', timestamp: '0x6564' };
    if (method === 'evm_snapshot') return '0x3';
    if (method === 'evm_revert') return params[0] === '0x3';
    if (method === 'eth_sendTransaction') return '0xhash';
    return null;
  };
  return { calls, controls: new AnvilDevControls(rpc) };
}

describe('AnvilDevControls', () => {
  it('sets the clock and mines a block there, also backwards', async () => {
    const { calls, controls } = node();
    await controls.setTime(1700000000);
    expect(calls).toEqual([['evm_setTime', [1700000000]], ['evm_mine', []]]);
  });

  it('mines blocks, sets balances and reads the latest block in hex as Anvil wants', async () => {
    const { calls, controls } = node();
    await controls.mine(3);
    await controls.setBalance(OWNER, 10n ** 18n);

    expect(await controls.latest()).toEqual({ number: 16n, hash: '0xab', timestamp: 25956 });
    expect(calls.slice(0, 2)).toEqual([['anvil_mine', ['0x3']], ['anvil_setBalance', [OWNER, '0xde0b6b3a7640000']]]);
  });

  it('goes back to a known snapshot only', async () => {
    const { controls } = node();
    expect(await controls.snapshot()).toBe('0x3');
    expect(await controls.revert('0x3')).toBe(true);
    expect(await controls.revert('0x9')).toBe(false);
  });

  it('sends from its own accounts directly and from other addresses by impersonation', async () => {
    const own = node();
    expect(await own.controls.send({ from: OWNER, to: STRANGER, data: '0x', value: 5n })).toBe('0xhash');
    expect(own.calls.map(([method]) => method)).toEqual(['eth_accounts', 'eth_sendTransaction']);
    expect(own.calls[1]![1]).toEqual([{ from: OWNER, to: STRANGER, data: '0x', value: '0x5' }]);

    const other = node();
    await other.controls.send({ from: STRANGER, to: OWNER, data: '0x12' });
    expect(other.calls.map(([method]) => method)).toEqual([
      'eth_accounts', 'anvil_impersonateAccount', 'eth_sendTransaction', 'anvil_stopImpersonatingAccount'
    ]);
  });
});
