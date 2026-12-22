import styles from './loading.module.css';

const WIDTHS = ['18rem', '70%', '55%', '62%', '40%'];

/** Holds the place of a page while it loads; `what` is read out by screen readers. */
export function Loading({ what }: { what: string }) {
  return (
    <div className={styles['lines']} role="status">
      <span className="unseen">Loading {what}…</span>
      {WIDTHS.map((width) => (
        <div key={width} className={styles['line']} style={{ maxWidth: width }} />
      ))}
    </div>
  );
}
