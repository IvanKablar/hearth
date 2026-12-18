import type { Transaction } from './api.ts';
import { AddressLink, BlockLink, ether, method, Status, Target, TxLink } from './format.tsx';

/** Transactions as a table. On an address page `current` marks that address and shows the direction. */
export function TransactionTable({ transactions, current }: { transactions: Transaction[]; current?: string }) {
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
            {current && <th />}
            <th>To</th>
            <th className="right">Value</th>
            <th>Status</th>
          </tr>
        </thead>
        <tbody>
          {transactions.map((tx) => (
            <tr key={tx.hash}>
              <td>
                <TxLink hash={tx.hash} />
              </td>
              <td className="mono muted">{method(tx)}</td>
              <td>
                <BlockLink number={tx.blockNumber} />
              </td>
              <td>
                <AddressLink address={tx.from} current={current} />
              </td>
              {current && (
                <td>
                  <span className="tag">{tx.from === current ? 'out' : 'in'}</span>
                </td>
              )}
              <td>
                <Target tx={tx} current={current} />
              </td>
              <td className="right num">{ether(tx.value)}</td>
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
