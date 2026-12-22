import { useEffect, useState } from 'react';
import { getJson, type Block, type Chain, type Transaction } from '../api.ts';
import { mergeBlocks } from '../blocks.ts';
import { BlockLink, time } from '../format.tsx';
import { HeatStrip, STRIP_BLOCKS } from '../heat-strip.tsx';
import { listen } from '../live-stream.ts';
import { shortTime } from '../time.ts';
import { TransactionTable } from '../transaction-table.tsx';
import { Loading } from '../ui/loading.tsx';
import styles from './home.module.css';

const SHOWN = 15;

/** Newest blocks and transactions of the chain, updated live. */
export function HomePage({ chain }: { chain: Chain }) {
  const [blocks, setBlocks] = useState<Block[] | null>(null);
  const [transactions, setTransactions] = useState<Transaction[]>([]);
  /** Hashes that arrived while the page was open. */
  const [fresh, setFresh] = useState<ReadonlySet<string>>(new Set());
  const [notice, setNotice] = useState('');

  useEffect(() => {
    const base = `/api/chains/${chain.id}`;
    let known: ReadonlySet<string> | null = null;
    let newest = -1n;
    const loadTransactions = () =>
      getJson<Transaction[]>(`${base}/transactions?limit=${SHOWN}`)
        .then((loaded) => {
          setTransactions(loaded);
          if (known) setFresh(new Set(loaded.map((tx) => tx.hash).filter((hash) => !known!.has(hash))));
          known = new Set(loaded.map((tx) => tx.hash));
        })
        .catch(() => {});
    const load = () => {
      getJson<Block[]>(`${base}/blocks?limit=${STRIP_BLOCKS}`)
        .then((loaded) => {
          // In place of what is shown: the chain may have started again while the page was hidden.
          setBlocks(loaded);
          newest = BigInt(loaded[0]?.number ?? -1);
          setNotice('');
        })
        .catch(() => setNotice('Hearth cannot be reached; trying again.'));
      void loadTransactions();
    };
    load();

    return listen(chain.id, {
      open: load,
      blocks: (data) => {
        const { blocks: added } = JSON.parse(data) as { blocks: Block[] };
        const missed = BigInt(added[0]?.number ?? 0) > newest + 1n;
        newest = BigInt(added.at(-1)?.number ?? newest);
        if (missed) return load();
        setBlocks((current) => mergeBlocks(current ?? [], added, STRIP_BLOCKS));
        if (added.some((block) => block.transactionCount > 0)) void loadTransactions();
        setNotice('');
      },
      reset: () => {
        setBlocks([]);
        setTransactions([]);
        known = null;
        newest = -1n;
        setNotice(`${chain.name} was restarted; reading it again from genesis.`);
      }
    });
  }, [chain]);

  return (
    <>
      <h1 className="unseen">{chain.name}</h1>
      {notice && (
        <p role="status" className="notice">
          {notice}
        </p>
      )}
      {!blocks && !notice && <Loading what="the latest blocks" />}
      {blocks && blocks.length > 0 && <HeatStrip blocks={blocks} />}
      {blocks && (
        <div className={styles['columns']}>
          <section>
            <h2 className={styles['heading']}>
              Latest blocks <span className="live">live</span>
            </h2>
            <div className="scroll">
              <table>
                <thead>
                  <tr>
                    <th>Block</th>
                    <th>Time</th>
                    <th className="right">Transactions</th>
                  </tr>
                </thead>
                <tbody>
                  {blocks.slice(0, SHOWN).map((block) => (
                    <tr key={block.number}>
                      <td>
                        <BlockLink number={block.number} />
                      </td>
                      <td className="num" title={time(block.timestamp)}>
                        {shortTime(block.timestamp, blocks[0]!.timestamp)}
                      </td>
                      <td className={block.transactionCount === 0 ? 'right num muted' : 'right num'}>{block.transactionCount}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </section>
          <section>
            <h2>Latest transactions</h2>
            <TransactionTable transactions={transactions} fresh={fresh} />
          </section>
        </div>
      )}
    </>
  );
}
