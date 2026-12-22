import { useJson, type BlockDetails, type Chain } from '../api.ts';
import { time } from '../format.tsx';
import { Link } from '../router.tsx';
import { TransactionTable } from '../transaction-table.tsx';
import { Copy } from '../ui/copy.tsx';
import { Loading } from '../ui/loading.tsx';
import styles from './block.module.css';

export function BlockPage({ chain, reference }: { chain: Chain; reference: string }) {
  const loaded = useJson<BlockDetails>(`/api/chains/${chain.id}/blocks/${reference}`);
  if (loaded.state === 'loading') return <Loading what="block" />;
  if (loaded.state === 'error') return <p className="error">{loaded.message}</p>;
  const { block, transactions } = loaded.data;
  const number = BigInt(block.number);

  return (
    <>
      <div className="title">
        <h1>
          Block <span className="num">{block.number}</span>
        </h1>
        <nav className={styles['pager']} aria-label="Neighbouring blocks">
          {number > 0n && <Link to={`/block/${number - 1n}`}>← {(number - 1n).toString()}</Link>}
          <Link to={`/block/${number + 1n}`}>{(number + 1n).toString()} →</Link>
        </nav>
      </div>
      <dl className="facts">
        <dt>Hash</dt>
        <dd className="mono">
          {block.hash} <Copy text={block.hash} what="block hash" />
        </dd>
        <dt>Parent</dt>
        <dd className="mono">
          {number > 0n ? <Link to={`/block/${number - 1n}`}>{block.parentHash}</Link> : block.parentHash}
        </dd>
        <dt>Time</dt>
        <dd className="num">
          {time(block.timestamp)} <span className="muted mono">{block.timestamp}</span>
        </dd>
        <dt>Transactions</dt>
        <dd className="num">{block.transactionCount}</dd>
      </dl>
      {transactions.length > 0 && (
        <section>
          <h2>Transactions</h2>
          <TransactionTable transactions={transactions} />
        </section>
      )}
    </>
  );
}
