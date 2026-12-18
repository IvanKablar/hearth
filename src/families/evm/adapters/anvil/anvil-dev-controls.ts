import type { DevControls, DevTransaction } from '../../../../core/index.ts';

/** Sends one JSON-RPC request and returns its result; errors are thrown as the transport reports them. */
export type Rpc = (method: string, params: unknown[]) => Promise<unknown>;

const quantity = (value: bigint | number) => `0x${value.toString(16)}`;

/**
 * Anvil's dev methods: `anvil_*` and the `evm_*` methods Hardhat introduced.
 * Tested against Anvil 1.5: `evm_setTime` accepts earlier times (block times then run backwards),
 * `evm_setNextBlockTimestamp` does not; `evm_revert` restores state, blocks and time.
 */
export class AnvilDevControls implements DevControls {
  private readonly rpc: Rpc;

  constructor(rpc: Rpc) {
    this.rpc = rpc;
  }

  async latest(): Promise<{ number: bigint; hash: string; timestamp: number }> {
    const block = (await this.rpc('eth_getBlockByNumber', ['latest', false])) as { number: string; hash: string; timestamp: string };
    return { number: BigInt(block.number), hash: block.hash.toLowerCase(), timestamp: Number(BigInt(block.timestamp)) };
  }

  async mine(blocks: number): Promise<void> {
    await this.rpc('anvil_mine', [quantity(blocks)]);
  }

  async setTime(timestamp: number): Promise<void> {
    await this.rpc('evm_setTime', [timestamp]);
    await this.rpc('evm_mine', []);
  }

  async snapshot(): Promise<string> {
    return String(await this.rpc('evm_snapshot', []));
  }

  async revert(id: string): Promise<boolean> {
    return (await this.rpc('evm_revert', [id])) === true;
  }

  async setBalance(address: string, wei: bigint): Promise<void> {
    await this.rpc('anvil_setBalance', [address, quantity(wei)]);
  }

  async accounts(): Promise<string[]> {
    return ((await this.rpc('eth_accounts', [])) as string[]).map((account) => account.toLowerCase());
  }

  async send({ from, to, data, value }: DevTransaction): Promise<string> {
    const transaction = { from, to, data, ...(value ? { value: quantity(value) } : {}) };
    if ((await this.accounts()).includes(from.toLowerCase())) {
      return String(await this.rpc('eth_sendTransaction', [transaction]));
    }
    // Any other address signs by impersonation, only for this one transaction.
    await this.rpc('anvil_impersonateAccount', [from]);
    try {
      return String(await this.rpc('eth_sendTransaction', [transaction]));
    } finally {
      await this.rpc('anvil_stopImpersonatingAccount', [from]);
    }
  }
}
