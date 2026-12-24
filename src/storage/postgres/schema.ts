/** The tables of the Postgres storage. */

/**
 * Raise when the tables change. The chain data is derived from the chain, so on a new
 * version the tables are dropped and the indexer reads the chain again. Artifacts stay while
 * their table has the same columns, so uploaded ones survive; otherwise they go as well, and
 * those from the artifact directories come back at the next start.
 */
export const SCHEMA_VERSION = 5;

/** The columns of the artifacts table; one more or less, and the table is made anew. */
export const ARTIFACT_COLUMNS = ['abi', 'compiler', 'id', 'masked_ranges', 'name', 'runtime_code', 'source_path', 'storage_layout'];

export const SCHEMA = `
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
  CREATE TABLE IF NOT EXISTS artifacts (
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
