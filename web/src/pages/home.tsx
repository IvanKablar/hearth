import { useEffect, useState } from 'react';
import { getJson, type Block, type Chain, type Transaction } from '../api.ts';
import { BlockLink, shortHash, time } from '../format.tsx';
import { listen } from '../live-stream.ts';
import { TransactionTable } from '../transaction-table.tsx';

const SHOWN = 15;

/** Newest blocks and transactions of the chain, updated live. */
export function HomePage({ chain }: { chain: Chain }) {
  const [blocks, setBlocks] = useState<Block[]>([]);
  const [transactions, setTransactions] = useState<Transaction[]>([]);
  const [notice, setNotice] = useState('');

  useEffect(() => {
    const base = `/api/chains/${chain.id}`;
    const loadTransactions = () =>
      getJson<Transaction[]>(`${base}/transactions?limit=${SHOWN}`).then(setTransactions).catch(() => {});
    const loadBlocks = () =>
      getJson<Block[]>(`${base}/blocks?limit=${SHOWN}`).then(setBlocks).catch(() => setNotice('API unreachable'));
    void loadBlocks();
    void loadTransactions();

    return listen(chain.id, {
      // Also when a hidden tab is shown again, for what happened meanwhile.
      open: () => {
        void loadBlocks();
        void loadTransactions();
      },
      blocks: (data) => {
        const { blocks: added } = JSON.parse(data) as { blocks: Block[] };
        setBlocks((current) => [...added.reverse(), ...current].slice(0, SHOWN));
        if (added.some((block) => block.transactionCount > 0)) void loadTransactions();
        setNotice('');
      },
      reset: () => {
        setBlocks([]);
        setTransactions([]);
        setNotice(`${chain.name} was restarted; reading it again from genesis.`);
      }
    });
  }, [chain]);

  return (
    <>
      {notice && (
        <p role="status" className="notice">
          {notice}
        </p>
      )}
      <section>
        <h2>
          Latest blocks <span className="live">live</span>
        </h2>
        <div className="scroll">
          <table>
            <thead>
              <tr>
                <th>Block</th>
                <th>Hash</th>
                <th>Time</th>
                <th className="right">Transactions</th>
              </tr>
            </thead>
            <tbody>
              {blocks.map((block) => (
                <tr key={block.hash}>
                  <td>
                    <BlockLink number={block.number} />
                  </td>
                  <td className="mono">{shortHash(block.hash)}</td>
                  <td>{time(block.timestamp)}</td>
                  <td className="right num">{block.transactionCount}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>
      <section>
        <h2>Latest transactions</h2>
        <TransactionTable transactions={transactions} />
      </section>
    </>
  );
}
