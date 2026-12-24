import type {
  BlockData,
  BlockHeader,
  BlockRange,
  ChainCursor,
  ContractPosition,
  EvmArtifact,
  EvmContractCreation,
  EvmEmittedEvent,
  EvmFunctionGas,
  EvmLog,
  EvmTimedLog,
  EvmTokenBalance,
  EvmTokenHolder,
  EvmTokenTransfer,
  EvmTransaction,
  EvmUnverifiedContract,
  EvmVerifiedContract,
  LogFilter,
  LogPosition,
  Storage,
  TokenStandard,
  TransactionPosition,
  TransferPosition,
  VerificationMatch
} from '../../core/index.ts';

const ZERO = `0x${'0'.repeat(40)}`;

const transferKey = (t: { blockNumber: bigint; logIndex: number; batchIndex: number }) =>
  [t.blockNumber, BigInt(t.logIndex), BigInt(t.batchIndex)] as const;

/** Whether transfer `a` comes before position `b` in the chain. */
function transferBefore(a: EvmTokenTransfer, b: TransferPosition): boolean {
  const [x, y] = [transferKey(a), transferKey(b)];
  for (let i = 0; i < 3; i++) if (x[i] !== y[i]) return x[i] < y[i];
  return false;
}

const newestTransferFirst = (a: EvmTokenTransfer, b: EvmTokenTransfer) => (transferBefore(a, b) ? 1 : transferBefore(b, a) ? -1 : 0);

const newestFirst = (a: EvmTransaction, b: EvmTransaction) =>
  a.blockNumber === b.blockNumber ? b.index - a.index : a.blockNumber < b.blockNumber ? 1 : -1;

const logBefore = (a: LogPosition, b: LogPosition) => a.blockNumber < b.blockNumber || (a.blockNumber === b.blockNumber && a.index < b.index);

const newestLogFirst = (a: EvmLog, b: EvmLog) => (logBefore(a, b) ? 1 : logBefore(b, a) ? -1 : 0);

/** Keeps everything in memory. For tests and short local runs without Postgres. */
export class MemoryStorage implements Storage {
  private readonly chains = new Map<string, BlockData[]>();
  private readonly artifactsById = new Map<string, EvmArtifact>();
  /** Per chain: address → artifact id and match. */
  private readonly verified = new Map<string, Map<string, { artifactId: string; match: VerificationMatch }>>();

  private blocksOf(chainId: string): BlockData[] {
    return this.chains.get(chainId) ?? [];
  }

  private transactionsOf(chainId: string): EvmTransaction[] {
    return this.blocksOf(chainId).flatMap((block) => block.transactions);
  }

  async cursor(chainId: string): Promise<ChainCursor | null> {
    const last = this.blocksOf(chainId).at(-1)?.header;
    return last ? { number: last.number, hash: last.hash } : null;
  }

  async saveBlocks(chainId: string, blocks: readonly BlockData[]): Promise<void> {
    this.chains.set(chainId, [...this.blocksOf(chainId), ...blocks]);
  }

  async clearChain(chainId: string): Promise<void> {
    this.chains.delete(chainId);
    this.verified.delete(chainId);
  }

  async rewindTo(chainId: string, number: bigint): Promise<void> {
    const gone = this.blocksOf(chainId).filter((block) => block.header.number > number);
    const verified = this.verified.get(chainId);
    for (const creation of gone.flatMap((block) => block.contractCreations)) verified?.delete(creation.address);
    this.chains.set(chainId, this.blocksOf(chainId).filter((block) => block.header.number <= number));
  }

  async latestBlocks(chainId: string, limit: number): Promise<BlockHeader[]> {
    return this.blocksOf(chainId).slice(-limit).reverse().map((block) => block.header);
  }

  async firstBlock(chainId: string): Promise<bigint | null> {
    return this.blocksOf(chainId)[0]?.header.number ?? null;
  }

  async block(chainId: string, number: bigint): Promise<BlockHeader | null> {
    return this.blocksOf(chainId).find((block) => block.header.number === number)?.header ?? null;
  }

  async blockByHash(chainId: string, hash: string): Promise<BlockHeader | null> {
    return this.blocksOf(chainId).find((block) => block.header.hash === hash)?.header ?? null;
  }

  async blockTransactions(chainId: string, number: bigint): Promise<EvmTransaction[]> {
    return [...(this.blocksOf(chainId).find((block) => block.header.number === number)?.transactions ?? [])];
  }

  async latestTransactions(chainId: string, limit: number): Promise<EvmTransaction[]> {
    return this.transactionsOf(chainId).sort(newestFirst).slice(0, limit);
  }

  async transaction(chainId: string, hash: string): Promise<EvmTransaction | null> {
    return this.transactionsOf(chainId).find((tx) => tx.hash === hash) ?? null;
  }

  async transactionLogs(chainId: string, hash: string): Promise<EvmLog[]> {
    return this.blocksOf(chainId)
      .flatMap((block) => block.logs)
      .filter((log) => log.transactionHash === hash);
  }

  async addressLogs(chainId: string, address: string, limit: number, before?: LogPosition): Promise<EvmLog[]> {
    return this.blocksOf(chainId)
      .flatMap((block) => block.logs)
      .filter((log) => log.address === address)
      .filter((log) => !before || logBefore(log, before))
      .sort(newestLogFirst)
      .slice(0, limit);
  }

  async chainLogs(chainId: string, limit: number, filter: LogFilter = {}, before?: LogPosition): Promise<EvmTimedLog[]> {
    const { address, topics } = filter;
    return this.blocksOf(chainId)
      .flatMap((block) => block.logs.map((log) => ({ ...log, timestamp: block.header.timestamp })))
      .filter((log) => !address || log.address === address)
      .filter((log) => !topics || topics.includes(log.topics[0] ?? ''))
      .filter((log) => !before || logBefore(log, before))
      .sort(newestLogFirst)
      .slice(0, limit);
  }

  async emittedEvents(chainId: string): Promise<EvmEmittedEvent[]> {
    const logs = this.blocksOf(chainId).flatMap((block) => block.logs);
    const pairs = new Map(logs.map(({ address, topics }) => [`${address} ${topics[0]}`, { address, topic0: topics[0] ?? null }]));
    return [...pairs.values()];
  }

  async addressTransactions(
    chainId: string,
    address: string,
    limit: number,
    before?: TransactionPosition
  ): Promise<EvmTransaction[]> {
    const creation = await this.contractCreation(chainId, address);
    return this.transactionsOf(chainId)
      .filter((tx) => tx.from === address || tx.to === address || tx.hash === creation?.transactionHash)
      .filter(
        (tx) =>
          !before ||
          tx.blockNumber < before.blockNumber ||
          (tx.blockNumber === before.blockNumber && tx.index < before.index)
      )
      .sort(newestFirst)
      .slice(0, limit);
  }

  async functionGas(chainId: string, address: string): Promise<EvmFunctionGas[]> {
    const bySelector = new Map<string, EvmFunctionGas>();
    for (const tx of this.transactionsOf(chainId)) {
      if (tx.to !== address) continue;
      const selector = tx.input.length >= 10 ? tx.input.slice(0, 10) : '0x';
      const known = bySelector.get(selector) ?? { selector, calls: 0, reverted: 0, totalGas: 0n, maxGas: 0n };
      bySelector.set(selector, {
        selector,
        calls: known.calls + 1,
        reverted: known.reverted + (tx.status === 'success' ? 0 : 1),
        totalGas: known.totalGas + tx.gasUsed,
        maxGas: tx.gasUsed > known.maxGas ? tx.gasUsed : known.maxGas
      });
    }
    return [...bySelector.values()].sort((a, b) => b.calls - a.calls || a.selector.localeCompare(b.selector));
  }

  private creationsOf(chainId: string): EvmContractCreation[] {
    return this.blocksOf(chainId).flatMap((block) => block.contractCreations);
  }

  async createdContracts(chainId: string, blocks?: BlockRange): Promise<string[]> {
    return this.creationsOf(chainId)
      .filter((creation) => !blocks || (creation.blockNumber >= blocks.from && creation.blockNumber <= blocks.to))
      .map((creation) => creation.address);
  }

  async contractCreation(chainId: string, address: string): Promise<EvmContractCreation | null> {
    return this.creationsOf(chainId).findLast((creation) => creation.address === address) ?? null;
  }

  async contractCreations(chainId: string, addresses: readonly string[]): Promise<EvmContractCreation[]> {
    const wanted = new Set(addresses);
    return this.creationsOf(chainId).filter((creation) => wanted.has(creation.address));
  }

  async unverifiedContracts(
    chainId: string,
    limit: number,
    { events, before }: { events: boolean; before?: ContractPosition }
  ): Promise<EvmUnverifiedContract[]> {
    const seen = new Map<string, EvmUnverifiedContract>();
    const see = (address: string, block: bigint, created: boolean) => {
      const known = seen.get(address);
      seen.set(address, { address, lastBlock: known && known.lastBlock > block ? known.lastBlock : block, created: created || !!known?.created });
    };
    for (const creation of this.creationsOf(chainId)) see(creation.address, creation.blockNumber, true);
    if (events) for (const log of this.blocksOf(chainId).flatMap((block) => block.logs)) see(log.address, log.blockNumber, false);
    const verified = this.verified.get(chainId);
    // Newest first, then by address downwards, as the pages continue.
    const later = (a: ContractPosition, b: ContractPosition) => (a.lastBlock !== b.lastBlock ? a.lastBlock > b.lastBlock : a.address > b.address);
    return [...seen.values()]
      .filter((contract) => !verified?.has(contract.address) && (!before || later(before, contract)))
      .sort((a, b) => (later(a, b) ? -1 : 1))
      .slice(0, limit);
  }

  private transfersOf(chainId: string): EvmTokenTransfer[] {
    return this.blocksOf(chainId).flatMap((block) => block.tokenTransfers);
  }

  private page(transfers: EvmTokenTransfer[], limit: number, before?: TransferPosition): EvmTokenTransfer[] {
    return transfers.filter((t) => !before || transferBefore(t, before)).sort(newestTransferFirst).slice(0, limit);
  }

  async transactionTokenTransfers(chainId: string, hash: string): Promise<EvmTokenTransfer[]> {
    return this.transfersOf(chainId).filter((t) => t.transactionHash === hash);
  }

  async addressTokenTransfers(
    chainId: string,
    address: string,
    limit: number,
    before?: TransferPosition
  ): Promise<EvmTokenTransfer[]> {
    return this.page(this.transfersOf(chainId).filter((t) => t.from === address || t.to === address), limit, before);
  }

  async tokenTransfers(chainId: string, token: string, limit: number, before?: TransferPosition): Promise<EvmTokenTransfer[]> {
    return this.page(this.transfersOf(chainId).filter((t) => t.token === token), limit, before);
  }

  async tokenStandard(chainId: string, token: string): Promise<TokenStandard | null> {
    return this.transfersOf(chainId).find((t) => t.token === token)?.standard ?? null;
  }

  async tokenHolders(chainId: string, token: string, limit: number): Promise<EvmTokenHolder[]> {
    const transfers = this.transfersOf(chainId).filter((t) => t.token === token);
    const standard = transfers[0]?.standard;
    const balances = new Map<string, EvmTokenHolder>();
    const add = (holder: string, tokenId: bigint | null, delta: bigint) => {
      const key = `${holder}/${tokenId ?? ''}`;
      const balance = (balances.get(key)?.balance ?? 0n) + delta;
      balances.set(key, { holder, tokenId, balance });
    };
    if (standard === 'ERC-721') {
      // The owner of a token is the receiver of its last transfer.
      const owners = new Map<bigint, string>();
      for (const t of [...transfers].sort(newestTransferFirst).reverse()) owners.set(t.tokenId!, t.to);
      for (const owner of owners.values()) add(owner, null, 1n);
    } else {
      const byId = standard === 'ERC-1155';
      for (const t of transfers) {
        add(t.to, byId ? t.tokenId : null, t.value);
        add(t.from, byId ? t.tokenId : null, -t.value);
      }
    }
    return [...balances.values()]
      .filter((h) => h.holder !== ZERO && h.balance > 0n)
      .sort((a, b) => (a.balance === b.balance ? a.holder.localeCompare(b.holder) : a.balance < b.balance ? 1 : -1))
      .slice(0, limit);
  }

  async tokenHolderCount(chainId: string, token: string): Promise<number> {
    return (await this.tokenHolders(chainId, token, Number.MAX_SAFE_INTEGER)).length;
  }

  async addressTokenBalances(chainId: string, address: string): Promise<EvmTokenBalance[]> {
    if (address === ZERO) return [];
    const touched = new Map<string, TokenStandard>();
    for (const t of this.transfersOf(chainId)) if (t.from === address || t.to === address) touched.set(t.token, t.standard);
    const balances: EvmTokenBalance[] = [];
    for (const [token, standard] of touched) {
      for (const holder of await this.tokenHolders(chainId, token, Number.MAX_SAFE_INTEGER)) {
        if (holder.holder === address) balances.push({ token, standard, tokenId: holder.tokenId, balance: holder.balance });
      }
    }
    const id = (b: EvmTokenBalance) => b.tokenId ?? -1n;
    return balances.sort((a, b) => a.token.localeCompare(b.token) || (id(a) < id(b) ? -1 : id(a) > id(b) ? 1 : 0));
  }

  async saveArtifacts(artifacts: readonly EvmArtifact[]): Promise<void> {
    for (const artifact of artifacts) this.artifactsById.set(artifact.id, artifact);
  }

  async artifacts(): Promise<EvmArtifact[]> {
    return [...this.artifactsById.values()];
  }

  async saveVerifiedContract(chainId: string, address: string, artifactId: string, match: VerificationMatch): Promise<void> {
    const chain = this.verified.get(chainId) ?? new Map<string, { artifactId: string; match: VerificationMatch }>();
    chain.set(address, { artifactId, match });
    this.verified.set(chainId, chain);
  }

  async verifiedContract(chainId: string, address: string): Promise<EvmVerifiedContract | null> {
    return (await this.verifiedContracts(chainId, [address]))[0] ?? null;
  }

  async verifiedContracts(chainId: string, addresses?: readonly string[]): Promise<EvmVerifiedContract[]> {
    const chain = this.verified.get(chainId) ?? new Map<string, { artifactId: string; match: VerificationMatch }>();
    return [...chain.entries()]
      .filter(([address]) => !addresses || addresses.includes(address))
      .flatMap(([address, { artifactId, match }]) => {
        const artifact = this.artifactsById.get(artifactId);
        return artifact ? [{ chainId, address, match, artifact }] : [];
      });
  }
}
