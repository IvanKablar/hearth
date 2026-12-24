import postgres from 'postgres';
import type {
  BlockData,
  BlockHeader,
  BlockRange,
  ChainCursor,
  ContractPosition,
  CodeRange,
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
  StorageLayout,
  TokenStandard,
  TransactionPosition,
  TransferPosition,
  VerificationMatch
} from '../../core/index.ts';

/**
 * Raise when the tables change. The chain data is derived from the chain, so on a new
 * version the tables are dropped and the indexer reads the chain again. Artifacts are
 * dropped as well and come back from the artifact directories at the next start.
 */
const SCHEMA_VERSION = 5;

const ZERO = `0x${'0'.repeat(40)}`;

const SCHEMA = `
  CREATE TABLE blocks (
    chain_id          text   NOT NULL,
    number            bigint NOT NULL,
    hash              text   NOT NULL,
    parent_hash       text   NOT NULL,
    timestamp         bigint NOT NULL,
    transaction_count int    NOT NULL,
    PRIMARY KEY (chain_id, number)
  );
  CREATE INDEX blocks_hash ON blocks (chain_id, hash);

  CREATE TABLE transactions (
    chain_id         text    NOT NULL,
    hash             text    NOT NULL,
    block_number     bigint  NOT NULL,
    tx_index         int     NOT NULL,
    from_address     text    NOT NULL,
    to_address       text,
    created_contract text,
    value            numeric NOT NULL,
    nonce            bigint  NOT NULL,
    input            text    NOT NULL,
    status           text    NOT NULL,
    gas_used         numeric NOT NULL,
    gas_price        numeric NOT NULL,
    PRIMARY KEY (chain_id, hash)
  );
  CREATE INDEX transactions_position ON transactions (chain_id, block_number DESC, tx_index DESC);
  CREATE INDEX transactions_from ON transactions (chain_id, from_address, block_number DESC, tx_index DESC);
  CREATE INDEX transactions_to ON transactions (chain_id, to_address, block_number DESC, tx_index DESC);

  -- One column per topic, so logs can later be found by event (topic0) or indexed argument.
  CREATE TABLE logs (
    chain_id         text   NOT NULL,
    block_number     bigint NOT NULL,
    log_index        int    NOT NULL,
    transaction_hash text   NOT NULL,
    address          text   NOT NULL,
    topic0           text,
    topic1           text,
    topic2           text,
    topic3           text,
    data             text   NOT NULL,
    PRIMARY KEY (chain_id, block_number, log_index)
  );
  CREATE INDEX logs_transaction ON logs (chain_id, transaction_hash);
  CREATE INDEX logs_address ON logs (chain_id, address, block_number DESC);

  -- Contracts created by transactions (direct) or by contracts during a transaction.
  CREATE TABLE contract_creations (
    chain_id         text    NOT NULL,
    address          text    NOT NULL,
    block_number     bigint  NOT NULL,
    transaction_hash text    NOT NULL,
    creator          text    NOT NULL,
    direct           boolean NOT NULL,
    PRIMARY KEY (chain_id, address)
  );
  CREATE INDEX contract_creations_block ON contract_creations (chain_id, block_number);

  -- One row per token movement; an ERC-1155 batch gives one row per token id.
  CREATE TABLE token_transfers (
    chain_id         text    NOT NULL,
    block_number     bigint  NOT NULL,
    log_index        int     NOT NULL,
    batch_index      int     NOT NULL,
    transaction_hash text    NOT NULL,
    token            text    NOT NULL,
    standard         text    NOT NULL,
    from_address     text    NOT NULL,
    to_address       text    NOT NULL,
    value            numeric NOT NULL,
    token_id         numeric,
    PRIMARY KEY (chain_id, block_number, log_index, batch_index)
  );
  CREATE INDEX token_transfers_transaction ON token_transfers (chain_id, transaction_hash);
  CREATE INDEX token_transfers_token ON token_transfers (chain_id, token, block_number DESC, log_index DESC, batch_index DESC);
  CREATE INDEX token_transfers_from ON token_transfers (chain_id, from_address, block_number DESC, log_index DESC, batch_index DESC);
  CREATE INDEX token_transfers_to ON token_transfers (chain_id, to_address, block_number DESC, log_index DESC, batch_index DESC);

  -- Compiled contracts (Foundry, Hardhat). ABI and ranges as JSON text.
  CREATE TABLE artifacts (
    id            text PRIMARY KEY,
    name          text NOT NULL,
    source_path   text NOT NULL,
    compiler      text,
    abi           text NOT NULL,
    runtime_code  text NOT NULL,
    masked_ranges text NOT NULL,
    storage_layout text
  );

  CREATE TABLE verified_contracts (
    chain_id    text NOT NULL,
    address     text NOT NULL,
    artifact_id text NOT NULL REFERENCES artifacts (id),
    match       text NOT NULL,
    PRIMARY KEY (chain_id, address)
  );

  CREATE TABLE cursors (
    chain_id text   PRIMARY KEY,
    number   bigint NOT NULL,
    hash     text   NOT NULL
  );
`;

/** Rows per INSERT, well below the Postgres limit of 65535 parameters. */
const CHUNK = 1000;

interface TransferRow {
  chain_id: string;
  block_number: bigint;
  log_index: number;
  batch_index: number;
  transaction_hash: string;
  token: string;
  standard: string;
  from_address: string;
  to_address: string;
  value: string;
  token_id: string | null;
}

interface CreationRow {
  chain_id: string;
  address: string;
  block_number: bigint;
  transaction_hash: string;
  creator: string;
  direct: boolean;
}

interface ArtifactRow {
  id: string;
  name: string;
  source_path: string;
  compiler: string | null;
  abi: string;
  runtime_code: string;
  masked_ranges: string;
  storage_layout: string | null;
}

interface BlockRow {
  chain_id: string;
  number: bigint;
  hash: string;
  parent_hash: string;
  timestamp: bigint;
  transaction_count: number;
}

interface TransactionRow {
  chain_id: string;
  hash: string;
  block_number: bigint;
  tx_index: number;
  from_address: string;
  to_address: string | null;
  created_contract: string | null;
  value: string;
  nonce: bigint;
  input: string;
  status: string;
  gas_used: string;
  gas_price: string;
}

interface LogRow {
  chain_id: string;
  block_number: bigint;
  log_index: number;
  transaction_hash: string;
  address: string;
  topic0: string | null;
  topic1: string | null;
  topic2: string | null;
  topic3: string | null;
  data: string;
}

function toBlock(row: BlockRow): BlockHeader {
  return {
    chainId: row.chain_id,
    number: row.number,
    hash: row.hash,
    parentHash: row.parent_hash,
    timestamp: Number(row.timestamp),
    transactionCount: row.transaction_count
  };
}

function toTransaction(row: TransactionRow): EvmTransaction {
  return {
    chainId: row.chain_id,
    hash: row.hash,
    blockNumber: row.block_number,
    index: row.tx_index,
    from: row.from_address,
    to: row.to_address,
    createdContract: row.created_contract,
    value: BigInt(row.value),
    nonce: Number(row.nonce),
    input: row.input,
    status: row.status === 'success' ? 'success' : 'reverted',
    gasUsed: BigInt(row.gas_used),
    gasPrice: BigInt(row.gas_price)
  };
}

function toLog(row: LogRow): EvmLog {
  return {
    chainId: row.chain_id,
    blockNumber: row.block_number,
    index: row.log_index,
    transactionHash: row.transaction_hash,
    address: row.address,
    topics: [row.topic0, row.topic1, row.topic2, row.topic3].filter((topic) => topic !== null),
    data: row.data
  };
}

function toTransfer(row: TransferRow): EvmTokenTransfer {
  return {
    chainId: row.chain_id,
    blockNumber: row.block_number,
    logIndex: row.log_index,
    batchIndex: row.batch_index,
    transactionHash: row.transaction_hash,
    token: row.token,
    standard: row.standard as TokenStandard,
    from: row.from_address,
    to: row.to_address,
    value: BigInt(row.value),
    tokenId: row.token_id === null ? null : BigInt(row.token_id)
  };
}

function toCreation(row: CreationRow): EvmContractCreation {
  return {
    chainId: row.chain_id,
    address: row.address,
    blockNumber: row.block_number,
    transactionHash: row.transaction_hash,
    creator: row.creator,
    direct: row.direct
  };
}

function toArtifact(row: ArtifactRow): EvmArtifact {
  return {
    id: row.id,
    name: row.name,
    sourcePath: row.source_path,
    compiler: row.compiler,
    abi: JSON.parse(row.abi) as unknown[],
    runtimeCode: row.runtime_code,
    maskedRanges: JSON.parse(row.masked_ranges) as CodeRange[],
    storageLayout: row.storage_layout === null ? null : (JSON.parse(row.storage_layout) as StorageLayout)
  };
}

/** Stores the indexed data in Postgres. */
export class PostgresStorage implements Storage {
  private readonly sql: postgres.Sql<{ bigint: bigint }>;
  /**
   * All artifacts, kept once read: every verification attempt compares against all of them. Saving drops the copy.
   * Assumes this Hearth is the only one writing artifacts into the database.
   */
  private artifactCopy: Promise<EvmArtifact[]> | null = null;

  constructor(url: string) {
    this.sql = postgres(url, { types: { bigint: postgres.BigInt }, onnotice: () => {} });
  }

  /** Creates the tables, or recreates them empty when their version is outdated. */
  async migrate(): Promise<void> {
    await this.sql.begin(async (sql) => {
      await sql`CREATE TABLE IF NOT EXISTS hearth_schema (version int NOT NULL)`;
      const [row] = await sql<{ version: number }[]>`SELECT version FROM hearth_schema`;
      if (row?.version === SCHEMA_VERSION) return;
      await sql`DROP TABLE IF EXISTS blocks, transactions, logs, contract_creations, token_transfers, verified_contracts, artifacts, cursors`;
      await sql.unsafe(SCHEMA);
      await sql`DELETE FROM hearth_schema`;
      await sql`INSERT INTO hearth_schema (version) VALUES (${SCHEMA_VERSION})`;
    });
  }

  async close(): Promise<void> {
    await this.sql.end();
  }

  async cursor(chainId: string): Promise<ChainCursor | null> {
    const [row] = await this.sql<{ number: bigint; hash: string }[]>`
      SELECT number, hash FROM cursors WHERE chain_id = ${chainId}`;
    return row ? { number: row.number, hash: row.hash } : null;
  }

  async saveBlocks(chainId: string, blocks: readonly BlockData[]): Promise<void> {
    const last = blocks.at(-1)?.header;
    if (!last) return;
    const blockRows: BlockRow[] = blocks.map(({ header }) => ({
      chain_id: chainId,
      number: header.number,
      hash: header.hash,
      parent_hash: header.parentHash,
      timestamp: BigInt(header.timestamp),
      transaction_count: header.transactionCount
    }));
    const transactionRows: TransactionRow[] = blocks.flatMap((block) =>
      block.transactions.map((tx) => ({
        chain_id: chainId,
        hash: tx.hash,
        block_number: tx.blockNumber,
        tx_index: tx.index,
        from_address: tx.from,
        to_address: tx.to,
        created_contract: tx.createdContract,
        value: tx.value.toString(),
        nonce: BigInt(tx.nonce),
        input: tx.input,
        status: tx.status,
        gas_used: tx.gasUsed.toString(),
        gas_price: tx.gasPrice.toString()
      }))
    );
    const logRows: LogRow[] = blocks.flatMap((block) =>
      block.logs.map((log) => ({
        chain_id: chainId,
        block_number: log.blockNumber,
        log_index: log.index,
        transaction_hash: log.transactionHash,
        address: log.address,
        topic0: log.topics[0] ?? null,
        topic1: log.topics[1] ?? null,
        topic2: log.topics[2] ?? null,
        topic3: log.topics[3] ?? null,
        data: log.data
      }))
    );
    // One row per address, the newest creation last wins; one INSERT must not update a row twice.
    const creationRows: CreationRow[] = [
      ...new Map(
        blocks.flatMap((block) =>
          block.contractCreations.map((creation): [string, CreationRow] => [
            creation.address,
            {
              chain_id: chainId,
              address: creation.address,
              block_number: creation.blockNumber,
              transaction_hash: creation.transactionHash,
              creator: creation.creator,
              direct: creation.direct
            }
          ])
        )
      ).values()
    ];
    const transferRows: TransferRow[] = blocks.flatMap((block) =>
      block.tokenTransfers.map((t) => ({
        chain_id: chainId,
        block_number: t.blockNumber,
        log_index: t.logIndex,
        batch_index: t.batchIndex,
        transaction_hash: t.transactionHash,
        token: t.token,
        standard: t.standard,
        from_address: t.from,
        to_address: t.to,
        value: t.value.toString(),
        token_id: t.tokenId === null ? null : t.tokenId.toString()
      }))
    );

    // Everything of the blocks and the cursor in one transaction: the cursor never points past stored data.
    await this.sql.begin(async (sql) => {
      for (let i = 0; i < blockRows.length; i += CHUNK) await sql`INSERT INTO blocks ${sql(blockRows.slice(i, i + CHUNK))}`;
      for (let i = 0; i < transactionRows.length; i += CHUNK) {
        await sql`INSERT INTO transactions ${sql(transactionRows.slice(i, i + CHUNK))}`;
      }
      for (let i = 0; i < logRows.length; i += CHUNK) await sql`INSERT INTO logs ${sql(logRows.slice(i, i + CHUNK))}`;
      for (let i = 0; i < creationRows.length; i += CHUNK) {
        // An address can be created again after its contract destroyed itself (CREATE2); the newest creation counts.
        await sql`
          INSERT INTO contract_creations ${sql(creationRows.slice(i, i + CHUNK))}
          ON CONFLICT (chain_id, address) DO UPDATE SET block_number = EXCLUDED.block_number,
            transaction_hash = EXCLUDED.transaction_hash, creator = EXCLUDED.creator, direct = EXCLUDED.direct`;
      }
      for (let i = 0; i < transferRows.length; i += CHUNK) {
        await sql`INSERT INTO token_transfers ${sql(transferRows.slice(i, i + CHUNK))}`;
      }
      await sql`
        INSERT INTO cursors (chain_id, number, hash) VALUES (${chainId}, ${last.number}, ${last.hash})
        ON CONFLICT (chain_id) DO UPDATE SET number = EXCLUDED.number, hash = EXCLUDED.hash`;
    });
  }

  async clearChain(chainId: string): Promise<void> {
    await this.sql.begin(async (sql) => {
      await sql`DELETE FROM verified_contracts WHERE chain_id = ${chainId}`;
      await sql`DELETE FROM token_transfers WHERE chain_id = ${chainId}`;
      await sql`DELETE FROM contract_creations WHERE chain_id = ${chainId}`;
      await sql`DELETE FROM logs WHERE chain_id = ${chainId}`;
      await sql`DELETE FROM transactions WHERE chain_id = ${chainId}`;
      await sql`DELETE FROM blocks WHERE chain_id = ${chainId}`;
      await sql`DELETE FROM cursors WHERE chain_id = ${chainId}`;
    });
  }

  async latestBlocks(chainId: string, limit: number): Promise<BlockHeader[]> {
    const rows = await this.sql<BlockRow[]>`
      SELECT * FROM blocks WHERE chain_id = ${chainId} ORDER BY number DESC LIMIT ${limit}`;
    return rows.map(toBlock);
  }

  async firstBlock(chainId: string): Promise<bigint | null> {
    const [row] = await this.sql<{ first: bigint | null }[]>`SELECT min(number) AS first FROM blocks WHERE chain_id = ${chainId}`;
    return row?.first ?? null;
  }

  async block(chainId: string, number: bigint): Promise<BlockHeader | null> {
    const [row] = await this.sql<BlockRow[]>`SELECT * FROM blocks WHERE chain_id = ${chainId} AND number = ${number}`;
    return row ? toBlock(row) : null;
  }

  async blockByHash(chainId: string, hash: string): Promise<BlockHeader | null> {
    const [row] = await this.sql<BlockRow[]>`SELECT * FROM blocks WHERE chain_id = ${chainId} AND hash = ${hash}`;
    return row ? toBlock(row) : null;
  }

  async blockTransactions(chainId: string, number: bigint): Promise<EvmTransaction[]> {
    const rows = await this.sql<TransactionRow[]>`
      SELECT * FROM transactions WHERE chain_id = ${chainId} AND block_number = ${number} ORDER BY tx_index`;
    return rows.map(toTransaction);
  }

  async latestTransactions(chainId: string, limit: number): Promise<EvmTransaction[]> {
    const rows = await this.sql<TransactionRow[]>`
      SELECT * FROM transactions WHERE chain_id = ${chainId}
      ORDER BY block_number DESC, tx_index DESC LIMIT ${limit}`;
    return rows.map(toTransaction);
  }

  async transaction(chainId: string, hash: string): Promise<EvmTransaction | null> {
    const [row] = await this.sql<TransactionRow[]>`
      SELECT * FROM transactions WHERE chain_id = ${chainId} AND hash = ${hash}`;
    return row ? toTransaction(row) : null;
  }

  async transactionLogs(chainId: string, hash: string): Promise<EvmLog[]> {
    const rows = await this.sql<LogRow[]>`
      SELECT * FROM logs WHERE chain_id = ${chainId} AND transaction_hash = ${hash} ORDER BY log_index`;
    return rows.map(toLog);
  }

  async addressLogs(chainId: string, address: string, limit: number, before?: LogPosition): Promise<EvmLog[]> {
    const after = before ? this.sql`AND (block_number, log_index) < (${before.blockNumber}, ${before.index})` : this.sql``;
    const rows = await this.sql<LogRow[]>`
      SELECT * FROM logs WHERE chain_id = ${chainId} AND address = ${address} ${after}
      ORDER BY block_number DESC, log_index DESC LIMIT ${limit}`;
    return rows.map(toLog);
  }

  async chainLogs(chainId: string, limit: number, filter: LogFilter = {}, before?: LogPosition): Promise<EvmTimedLog[]> {
    const { sql } = this;
    const { address, topics } = filter;
    if (topics?.length === 0) return [];
    const rows = await sql<(LogRow & { timestamp: bigint })[]>`
      SELECT l.*, b.timestamp FROM logs l JOIN blocks b ON b.chain_id = l.chain_id AND b.number = l.block_number
      WHERE l.chain_id = ${chainId}
        ${address ? sql`AND l.address = ${address}` : sql``}
        ${topics ? sql`AND l.topic0 IN ${sql(topics as string[])}` : sql``}
        ${before ? sql`AND (l.block_number, l.log_index) < (${before.blockNumber}, ${before.index})` : sql``}
      ORDER BY l.block_number DESC, l.log_index DESC LIMIT ${limit}`;
    return rows.map((row) => ({ ...toLog(row), timestamp: Number(row.timestamp) }));
  }

  async emittedEvents(chainId: string): Promise<EvmEmittedEvent[]> {
    return [...(await this.sql<EvmEmittedEvent[]>`SELECT DISTINCT address, topic0 FROM logs WHERE chain_id = ${chainId}`)];
  }

  async addressTransactions(
    chainId: string,
    address: string,
    limit: number,
    before?: TransactionPosition
  ): Promise<EvmTransaction[]> {
    // Pages continue from a position instead of an offset, so deep pages stay as fast as the first.
    const after = before
      ? this.sql`AND (block_number, tx_index) < (${before.blockNumber}, ${before.index})`
      : this.sql``;
    const rows = await this.sql<TransactionRow[]>`
      SELECT * FROM transactions
      WHERE chain_id = ${chainId}
        AND (from_address = ${address} OR to_address = ${address} OR hash IN (
          SELECT transaction_hash FROM contract_creations WHERE chain_id = ${chainId} AND address = ${address}))
        ${after}
      ORDER BY block_number DESC, tx_index DESC LIMIT ${limit}`;
    return rows.map(toTransaction);
  }

  async functionGas(chainId: string, address: string): Promise<EvmFunctionGas[]> {
    const rows = await this.sql<{ selector: string; calls: number; reverted: number; total: string; max: string }[]>`
      SELECT CASE WHEN length(input) >= 10 THEN left(input, 10) ELSE '0x' END AS selector,
             count(*)::int AS calls, (count(*) FILTER (WHERE status <> 'success'))::int AS reverted,
             sum(gas_used) AS total, max(gas_used) AS max
      FROM transactions WHERE chain_id = ${chainId} AND to_address = ${address}
      GROUP BY 1 ORDER BY calls DESC, selector`;
    return rows.map((row) => ({
      selector: row.selector,
      calls: row.calls,
      reverted: row.reverted,
      totalGas: BigInt(row.total),
      maxGas: BigInt(row.max)
    }));
  }

  async createdContracts(chainId: string, blocks?: BlockRange): Promise<string[]> {
    const within = blocks ? this.sql`AND block_number BETWEEN ${blocks.from} AND ${blocks.to}` : this.sql``;
    const rows = await this.sql<{ address: string }[]>`
      SELECT address FROM contract_creations WHERE chain_id = ${chainId} ${within} ORDER BY block_number, address`;
    return rows.map((row) => row.address);
  }

  async contractCreation(chainId: string, address: string): Promise<EvmContractCreation | null> {
    const [row] = await this.sql<CreationRow[]>`
      SELECT * FROM contract_creations WHERE chain_id = ${chainId} AND address = ${address}`;
    return row ? toCreation(row) : null;
  }

  async contractCreations(chainId: string, addresses: readonly string[]): Promise<EvmContractCreation[]> {
    if (addresses.length === 0) return [];
    const rows = await this.sql<CreationRow[]>`
      SELECT * FROM contract_creations WHERE chain_id = ${chainId} AND address IN ${this.sql([...addresses])}`;
    return rows.map(toCreation);
  }

  async unverifiedContracts(
    chainId: string,
    limit: number,
    { events, before }: { events: boolean; before?: ContractPosition }
  ): Promise<EvmUnverifiedContract[]> {
    const emitters = events
      ? this.sql`UNION ALL SELECT address, max(block_number), false FROM logs WHERE chain_id = ${chainId} GROUP BY address`
      : this.sql``;
    const after = before ? this.sql`HAVING (max(block_number), address) < (${before.lastBlock}, ${before.address})` : this.sql``;
    const rows = await this.sql<{ address: string; last_block: bigint; created: boolean }[]>`
      SELECT address, max(block_number) AS last_block, bool_or(created) AS created
      FROM (
        SELECT address, block_number, true AS created FROM contract_creations WHERE chain_id = ${chainId}
        ${emitters}
      ) AS seen
      WHERE NOT EXISTS (SELECT 1 FROM verified_contracts v WHERE v.chain_id = ${chainId} AND v.address = seen.address)
      GROUP BY address ${after}
      ORDER BY last_block DESC, address DESC
      LIMIT ${limit}`;
    return rows.map((row) => ({ address: row.address, lastBlock: BigInt(row.last_block), created: row.created }));
  }

  private transfersBefore(before?: TransferPosition) {
    return before
      ? this.sql`AND (block_number, log_index, batch_index) < (${before.blockNumber}, ${before.logIndex}, ${before.batchIndex})`
      : this.sql``;
  }

  async transactionTokenTransfers(chainId: string, hash: string): Promise<EvmTokenTransfer[]> {
    const rows = await this.sql<TransferRow[]>`
      SELECT * FROM token_transfers WHERE chain_id = ${chainId} AND transaction_hash = ${hash}
      ORDER BY log_index, batch_index`;
    return rows.map(toTransfer);
  }

  async addressTokenTransfers(
    chainId: string,
    address: string,
    limit: number,
    before?: TransferPosition
  ): Promise<EvmTokenTransfer[]> {
    const rows = await this.sql<TransferRow[]>`
      SELECT * FROM token_transfers
      WHERE chain_id = ${chainId} AND (from_address = ${address} OR to_address = ${address}) ${this.transfersBefore(before)}
      ORDER BY block_number DESC, log_index DESC, batch_index DESC LIMIT ${limit}`;
    return rows.map(toTransfer);
  }

  async tokenTransfers(chainId: string, token: string, limit: number, before?: TransferPosition): Promise<EvmTokenTransfer[]> {
    const rows = await this.sql<TransferRow[]>`
      SELECT * FROM token_transfers WHERE chain_id = ${chainId} AND token = ${token} ${this.transfersBefore(before)}
      ORDER BY block_number DESC, log_index DESC, batch_index DESC LIMIT ${limit}`;
    return rows.map(toTransfer);
  }

  async tokenStandard(chainId: string, token: string): Promise<TokenStandard | null> {
    const [row] = await this.sql<{ standard: string }[]>`
      SELECT standard FROM token_transfers WHERE chain_id = ${chainId} AND token = ${token} LIMIT 1`;
    return row ? (row.standard as TokenStandard) : null;
  }

  /** Current holders of a token as a query to wrap: holder, token_id, balance; the zero address left out. */
  private holders(chainId: string, token: string, standard: TokenStandard) {
    if (standard === 'ERC-721') {
      // The owner of a token is the receiver of its last transfer.
      return this.sql`
        SELECT holder, NULL::numeric AS token_id, count(*) AS balance FROM (
          SELECT DISTINCT ON (token_id) to_address AS holder FROM token_transfers
          WHERE chain_id = ${chainId} AND token = ${token}
          ORDER BY token_id, block_number DESC, log_index DESC, batch_index DESC
        ) owners
        WHERE holder <> ${ZERO} GROUP BY holder`;
    }
    // Received minus sent; per token id for ERC-1155.
    const id = standard === 'ERC-1155' ? this.sql`token_id` : this.sql`NULL::numeric`;
    return this.sql`
      SELECT holder, token_id, sum(delta) AS balance FROM (
        SELECT to_address AS holder, ${id} AS token_id, value AS delta
        FROM token_transfers WHERE chain_id = ${chainId} AND token = ${token}
        UNION ALL
        SELECT from_address, ${id}, -value
        FROM token_transfers WHERE chain_id = ${chainId} AND token = ${token}
      ) moves
      WHERE holder <> ${ZERO} GROUP BY holder, token_id HAVING sum(delta) > 0`;
  }

  async tokenHolders(chainId: string, token: string, limit: number): Promise<EvmTokenHolder[]> {
    const standard = await this.tokenStandard(chainId, token);
    if (!standard) return [];
    const rows = await this.sql<{ holder: string; token_id: string | null; balance: string }[]>`
      SELECT * FROM (${this.holders(chainId, token, standard)}) h ORDER BY balance DESC, holder LIMIT ${limit}`;
    return rows.map((row) => ({
      holder: row.holder,
      tokenId: row.token_id === null ? null : BigInt(row.token_id),
      balance: BigInt(row.balance)
    }));
  }

  async tokenHolderCount(chainId: string, token: string): Promise<number> {
    const standard = await this.tokenStandard(chainId, token);
    if (!standard) return 0;
    const [row] = await this.sql<{ count: number }[]>`SELECT count(*)::int AS count FROM (${this.holders(chainId, token, standard)}) h`;
    return row?.count ?? 0;
  }

  async addressTokenBalances(chainId: string, address: string): Promise<EvmTokenBalance[]> {
    if (address === ZERO) return [];
    const rows = await this.sql<{ token: string; standard: string; token_id: string | null; balance: string }[]>`
      SELECT token, standard, token_id, balance FROM (
        -- ERC-20 and ERC-1155: received minus sent, per token id for ERC-1155.
        SELECT token, standard, token_id, sum(delta) AS balance FROM (
          SELECT token, standard, CASE WHEN standard = 'ERC-1155' THEN token_id END AS token_id, value AS delta
          FROM token_transfers WHERE chain_id = ${chainId} AND to_address = ${address} AND standard <> 'ERC-721'
          UNION ALL
          SELECT token, standard, CASE WHEN standard = 'ERC-1155' THEN token_id END, -value
          FROM token_transfers WHERE chain_id = ${chainId} AND from_address = ${address} AND standard <> 'ERC-721'
        ) moves GROUP BY token, standard, token_id HAVING sum(delta) > 0
        UNION ALL
        -- ERC-721: tokens whose last transfer went to the address.
        SELECT token, standard, NULL::numeric, count(*) FROM (
          SELECT DISTINCT ON (token, token_id) token, standard, to_address FROM token_transfers
          WHERE chain_id = ${chainId} AND standard = 'ERC-721' AND token IN (
            SELECT token FROM token_transfers WHERE chain_id = ${chainId} AND to_address = ${address} AND standard = 'ERC-721')
          ORDER BY token, token_id, block_number DESC, log_index DESC, batch_index DESC
        ) owners WHERE to_address = ${address} GROUP BY token, standard
      ) held
      ORDER BY token, token_id NULLS FIRST`;
    return rows.map((row) => ({
      token: row.token,
      standard: row.standard as TokenStandard,
      tokenId: row.token_id === null ? null : BigInt(row.token_id),
      balance: BigInt(row.balance)
    }));
  }

  async saveArtifacts(artifacts: readonly EvmArtifact[]): Promise<void> {
    const rows: ArtifactRow[] = artifacts.map((artifact) => ({
      id: artifact.id,
      name: artifact.name,
      source_path: artifact.sourcePath,
      compiler: artifact.compiler,
      abi: JSON.stringify(artifact.abi),
      runtime_code: artifact.runtimeCode,
      masked_ranges: JSON.stringify(artifact.maskedRanges),
      storage_layout: artifact.storageLayout ? JSON.stringify(artifact.storageLayout) : null
    }));
    try {
      for (let i = 0; i < rows.length; i += CHUNK) {
        await this.sql`INSERT INTO artifacts ${this.sql(rows.slice(i, i + CHUNK))} ON CONFLICT (id) DO NOTHING`;
      }
    } finally {
      this.artifactCopy = null;
    }
  }

  /** The same array until artifacts are saved again; callers only read it. */
  async artifacts(): Promise<EvmArtifact[]> {
    this.artifactCopy ??= this.sql<ArtifactRow[]>`SELECT * FROM artifacts ORDER BY source_path, name`.then(
      (rows) => rows.map(toArtifact),
      (error: unknown) => {
        this.artifactCopy = null;
        throw error;
      }
    );
    return this.artifactCopy;
  }

  async saveVerifiedContract(chainId: string, address: string, artifactId: string, match: VerificationMatch): Promise<void> {
    await this.sql`
      INSERT INTO verified_contracts (chain_id, address, artifact_id, match) VALUES (${chainId}, ${address}, ${artifactId}, ${match})
      ON CONFLICT (chain_id, address) DO UPDATE SET artifact_id = EXCLUDED.artifact_id, match = EXCLUDED.match`;
  }

  async verifiedContract(chainId: string, address: string): Promise<EvmVerifiedContract | null> {
    return (await this.verifiedContracts(chainId, [address]))[0] ?? null;
  }

  async verifiedContracts(chainId: string, addresses?: readonly string[]): Promise<EvmVerifiedContract[]> {
    if (addresses && addresses.length === 0) return [];
    const rows = await this.sql<(ArtifactRow & { address: string; match: string })[]>`
      SELECT v.address, v.match, a.* FROM verified_contracts v JOIN artifacts a ON a.id = v.artifact_id
      WHERE v.chain_id = ${chainId} ${addresses ? this.sql`AND v.address IN ${this.sql(addresses as string[])}` : this.sql``}
      ORDER BY a.name, v.address`;
    return rows.map((row) => ({
      chainId,
      address: row.address,
      match: row.match as VerificationMatch,
      artifact: toArtifact(row)
    }));
  }
}
