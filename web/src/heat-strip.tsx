import type { CSSProperties } from 'react';
import type { Block } from './api.ts';
import { barOf, blockTime, heatOf } from './blocks.ts';
import styles from './heat-strip.module.css';
import { Link } from './router.tsx';
import { time } from './time.ts';

export const STRIP_BLOCKS = 60;

const plural = (count: number, what: string) => `${count.toLocaleString()} ${what}${count === 1 ? '' : 's'}`;

/** The last blocks as bars, newest right: the taller, the more transactions; the hotter, the newer. */
export function HeatStrip({ blocks }: { blocks: readonly Block[] }) {
  const most = Math.max(...blocks.map((block) => block.transactionCount), 0);
  const transactions = blocks.reduce((sum, block) => sum + block.transactionCount, 0);
  const seconds = blockTime(blocks);
  return (
    <div className={styles['strip']}>
      <div className={styles['bars']} data-empty={most === 0 || undefined}>
        {blocks
          .map((block, newer) => (
            <Link
              key={block.number}
              to={`/block/${block.number}`}
              className={styles['bar']}
              title={`Block ${block.number} · ${plural(block.transactionCount, 'transaction')} · ${time(block.timestamp)}`}
              data-heat={heatOf(newer)}
              style={{ '--share': barOf(block.transactionCount, most) } as CSSProperties}
            >
              <span className="unseen">Block {block.number}</span>
            </Link>
          ))
          .reverse()}
      </div>
      <p className={`${styles['caption']} muted`}>
        <span>
          {plural(transactions, 'transaction')} in the last {plural(blocks.length, 'block')}
          {seconds !== null && `, a block every ${seconds < 10 ? Number(seconds.toFixed(1)) : Math.round(seconds)} s`}
        </span>
        <span>Taller bars hold more transactions; new blocks glow and cool down.</span>
      </p>
    </div>
  );
}
