import { Fragment } from 'react';
import { useJson, type Chain, type TransactionDetails } from '../api.ts';
import { AddressLink, Arguments, BlockLink, ether, fee, gwei, method, Status, Target, Verified } from '../format.tsx';
import { Trace } from '../trace.tsx';
import { TransferTable } from '../transfer-table.tsx';
import { Copy } from '../ui/copy.tsx';
import { Loading } from '../ui/loading.tsx';
import styles from './transaction.module.css';

export function TransactionPage({ chain, hash }: { chain: Chain; hash: string }) {
  const loaded = useJson<TransactionDetails>(`/api/chains/${chain.id}/transactions/${hash}`);
  if (loaded.state === 'loading') return <Loading what="transaction" />;
  if (loaded.state === 'error') return <p className="error">{loaded.message}</p>;
  const { transaction: tx, contract, call, logs, tokenTransfers, tokens } = loaded.data;

  return (
    <>
      <div className="title">
        <h1>Transaction</h1>
        <Status status={tx.status} />
      </div>
      <dl className="facts">
        <dt>Hash</dt>
        <dd className="mono">
          {tx.hash} <Copy text={tx.hash} what="transaction hash" />
        </dd>
        <dt>Block</dt>
        <dd>
          <BlockLink number={tx.blockNumber} /> <span className="muted">position {tx.index}</span>
        </dd>
        <dt>From</dt>
        <dd>
          <AddressLink address={tx.from} /> <Copy text={tx.from} what="sender" /> <span className="muted">nonce {tx.nonce}</span>
        </dd>
        <dt>To</dt>
        <dd>
          <Target tx={tx} /> {(tx.to ?? tx.createdContract) && <Copy text={(tx.to ?? tx.createdContract)!} what="receiver" />}
          {contract && (
            <>
              {' '}
              <span className="muted">{contract.name}</span> <Verified match={contract.match} />
            </>
          )}
        </dd>
        <dt>Value</dt>
        <dd className="num">{ether(tx.value)}</dd>
        <dt>Fee</dt>
        <dd className="num">
          {fee(tx)}{' '}
          <span className="muted">
            {BigInt(tx.gasUsed).toLocaleString()} gas at {gwei(tx.gasPrice)}
          </span>
        </dd>
        <dt>Method</dt>
        <dd className="mono">{call ? call.signature : method(tx)}</dd>
        {call && (
          <>
            <dt>Arguments</dt>
            <dd>
              <Arguments decoded={call} />
            </dd>
          </>
        )}
        <dt>Input</dt>
        <dd>
          {tx.input === '0x' ? (
            <span className="muted">empty</span>
          ) : (
            <details>
              <summary>{(tx.input.length - 2) / 2} bytes</summary>
              <pre className="data">{tx.input}</pre>
            </details>
          )}
        </dd>
      </dl>

      {tokenTransfers.length > 0 && (
        <section>
          <h2>
            Token transfers <span className="muted num">{tokenTransfers.length}</span>
          </h2>
          <TransferTable transfers={tokenTransfers} tokens={tokens} />
        </section>
      )}

      <section>
        <h2>Call trace</h2>
        <Trace chain={chain} hash={tx.hash} failed={tx.status === 'reverted'} />
      </section>

      <section>
        <h2>
          Logs <span className="muted num">{logs.length}</span>
        </h2>
        {logs.length === 0 && <p className="muted">This transaction emitted no logs.</p>}
        {logs.map((log) => (
          <article key={log.index} className={styles['log']}>
            <header>
              {log.decoded && <strong className="mono">{log.decoded.name}</strong>} <AddressLink address={log.address} />
              <span className="muted num">#{log.index}</span>
            </header>
            {log.decoded ? (
              <Arguments decoded={log.decoded} />
            ) : (
              <dl className="facts">
                {log.topics.map((topic, i) => (
                  <Fragment key={i}>
                    <dt>Topic {i}</dt>
                    <dd className="mono">{topic}</dd>
                  </Fragment>
                ))}
                <dt>Data</dt>
                <dd>{log.data === '0x' ? <span className="muted">empty</span> : <pre className="data">{log.data}</pre>}</dd>
              </dl>
            )}
          </article>
        ))}
      </section>
    </>
  );
}
