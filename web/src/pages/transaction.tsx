import { Fragment } from 'react';
import { useJson, type Chain, type TransactionDetails } from '../api.ts';
import { AddressLink, Arguments, BlockLink, ether, fee, gwei, method, Status, Target, Verified } from '../format.tsx';
import { Trace } from '../trace.tsx';
import { TransferTable } from '../transfer-table.tsx';

export function TransactionPage({ chain, hash }: { chain: Chain; hash: string }) {
  const loaded = useJson<TransactionDetails>(`/api/chains/${chain.id}/transactions/${hash}`);
  if (loaded.state === 'loading') return <p className="muted">Loading transaction…</p>;
  if (loaded.state === 'error') return <p className="error">{loaded.message}</p>;
  const { transaction: tx, contract, call, logs, tokenTransfers, tokens } = loaded.data;

  return (
    <>
      <h2>Transaction</h2>
      <dl className="facts">
        <dt>Hash</dt>
        <dd className="mono">{tx.hash}</dd>
        <dt>Status</dt>
        <dd>
          <Status status={tx.status} />
        </dd>
        <dt>Block</dt>
        <dd>
          <BlockLink number={tx.blockNumber} /> <span className="muted">position {tx.index}</span>
        </dd>
        <dt>From</dt>
        <dd>
          <AddressLink address={tx.from} /> <span className="muted">nonce {tx.nonce}</span>
        </dd>
        <dt>To</dt>
        <dd>
          <Target tx={tx} />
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
          <h3>Token transfers ({tokenTransfers.length})</h3>
          <TransferTable transfers={tokenTransfers} tokens={tokens} />
        </section>
      )}

      <section>
        <h3>Call trace</h3>
        <Trace chain={chain} hash={tx.hash} failed={tx.status === 'reverted'} />
      </section>

      <section>
        <h3>Logs ({logs.length})</h3>
        {logs.length === 0 && <p className="muted">This transaction emitted no logs.</p>}
        {logs.map((log) => (
          <article key={log.index} className="log">
            <header>
              <span className="tag">#{log.index}</span> <AddressLink address={log.address} />
              {log.decoded && <span className="mono"> {log.decoded.signature}</span>}
            </header>
            {log.decoded ? (
              <div className="facts">
                <Arguments decoded={log.decoded} />
              </div>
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
