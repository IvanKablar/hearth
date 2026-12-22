import { useEffect, useState } from 'react';
import { getJson, type Block, type Chain } from './api.ts';
import styles from './chain-pulse.module.css';
import { listen } from './live-stream.ts';
import { Link } from './router.tsx';
import { clockNote, time } from './time.ts';

/** The chain's latest block on every page, and how its clock stands: a dev chain's may have been moved. */
export function ChainPulse({ chain }: { chain: Chain }) {
  const [latest, setLatest] = useState<Block | null>(null);
  const [online, setOnline] = useState(true);
  const [now, setNow] = useState(() => Date.now() / 1000);

  useEffect(() => {
    const load = () =>
      void getJson<Block[]>(`/api/chains/${chain.id}/blocks?limit=1`)
        .then(([block]) => setLatest(block ?? null))
        .catch(() => {});
    load();
    const timer = setInterval(() => setNow(Date.now() / 1000), 15_000);
    const stop = listen(chain.id, {
      open: () => {
        setOnline(true);
        load();
      },
      error: () => setOnline(false),
      blocks: (data) => {
        const { blocks } = JSON.parse(data) as { blocks: Block[] };
        setLatest((current) => blocks.at(-1) ?? current);
        setNow(Date.now() / 1000);
      },
      reset: () => setLatest(null)
    });
    return () => {
      clearInterval(timer);
      stop();
    };
  }, [chain.id]);

  if (!latest) return <span className="muted">{chain.name}</span>;
  const note = clockNote(latest.timestamp, now);
  return (
    <Link
      to={`/block/${latest.number}`}
      className={styles['pulse']}
      title={`${chain.name}, latest block at ${time(latest.timestamp)}${online ? '' : '; connection to Hearth lost'}`}
    >
      <span key={latest.number} className={online ? styles['spark'] : `${styles['spark']} ${styles['offline']}`} />
      <span className="unseen">Latest block</span>
      <span className={`${styles['number']} num`}>{latest.number}</span>
      {online ? note && <span className={note.endsWith('ahead') ? styles['ahead'] : 'muted'}>{note}</span> : <span className="muted">connecting…</span>}
    </Link>
  );
}
