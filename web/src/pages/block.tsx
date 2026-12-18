import { useJson, type BlockDetails, type Chain } from '../api.ts';
import { time } from '../format.tsx';
import { Link } from '../router.tsx';
import { TransactionTable } from '../transaction-table.tsx';

export function BlockPage({ chain, reference }: { chain: Chain; reference: string }) {
  const loaded = useJson<BlockDetails>(`/api/chains/${chain.id}/blocks/${reference}`);
  if (loaded.state === 'loading') return <p className="muted">Loading block…</p>;
  if (loaded.state === 'error') return <p className="error">{loaded.message}</p>;
  const { block, transactions } = loaded.data;
  const number = BigInt(block.number);

  return (
    <>
      <h2>
        Block <span className="num">{block.number}</span>
      </h2>
      <nav className="pager">
        {number > 0n && <Link to={`/block/${number - 1n}`}>← Block {(number - 1n).toString()}</Link>}
        <Link to={`/block/${number + 1n}`}>Block {(number + 1n).toString()} →</Link>
      </nav>
      <dl className="facts">
        <dt>Hash</dt>
        <dd className="mono">{block.hash}</dd>
        <dt>Parent</dt>
        <dd className="mono">{block.parentHash}</dd>
        <dt>Time</dt>
        <dd>{time(block.timestamp)}</dd>
        <dt>Transactions</dt>
        <dd className="num">{block.transactionCount}</dd>
      </dl>
      <section>
        <h3>Transactions</h3>
        <TransactionTable transactions={transactions} />
      </section>
    </>
  );
}
