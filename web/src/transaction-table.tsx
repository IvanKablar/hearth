import type { Transaction } from './api.ts';
import { AddressLink, BlockLink, Ether, method, Status, Target, TxLink } from './format.tsx';

/** Transactions as a table. On an address page `current` marks that address and shows the direction; `fresh` ones light up. */
export function TransactionTable({ transactions, current, fresh }: { transactions: Transaction[]; current?: string; fresh?: ReadonlySet<string> }) {
  if (transactions.length === 0) return <p className="muted">No transactions.</p>;
  return (
    <div className="scroll">
      <table>
        <thead>
          <tr>
            <th>Transaction</th>
            <th>Method</th>
            <th>Block</th>
            <th>From</th>
            {current && (
              <th>
                <span className="unseen">Direction</span>
              </th>
            )}
            <th>To</th>
            <th className="right">Value</th>
            <th>Status</th>
          </tr>
        </thead>
        <tbody>
          {transactions.map((tx) => (
            <tr key={tx.hash} className={[tx.status === 'reverted' && 'failed', fresh?.has(tx.hash) && 'fresh'].filter(Boolean).join(' ') || undefined}>
              <td>
                <TxLink hash={tx.hash} />
              </td>
              <td className="mono">{method(tx)}</td>
              <td>
                <BlockLink number={tx.blockNumber} />
              </td>
              <td>
                <AddressLink address={tx.from} current={current} />
              </td>
              {current && (
                <td>
                  <span className={tx.from === current ? 'tag' : 'tag in'}>{tx.from === current ? 'out' : 'in'}</span>
                </td>
              )}
              <td>
                <Target tx={tx} current={current} />
              </td>
              <td className="right">
                <Ether wei={tx.value} />
              </td>
              <td>
                <Status status={tx.status} />
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
