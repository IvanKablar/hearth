import { createContext, useContext, useState } from 'react';
import { getJson, postDev, type Chain, type DevState } from './api.ts';
import styles from './date-value.module.css';
import { secondsOf } from './dates.ts';
import { time } from './time.ts';

/** What a page offers to do with a date found in a contract; nothing when left out. */
export interface DateActions {
  /** Fills the date field of reads and test runs. */
  readonly use: (seconds: number) => void;
  /** Set on chains whose clock can be moved. */
  readonly chain: Chain | null;
}

export const DateActionsContext = createContext<DateActions | null>(null);

/** Moves the chain's clock to the date, after saying from when to when: on a shared chain it moves for everybody. */
function JumpButton({ chain, to }: { chain: Chain; to: number }) {
  const [from, setFrom] = useState<number | null>(null);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  const run = (step: () => Promise<void>) => {
    setBusy(true);
    setMessage('');
    step()
      .catch((error: unknown) => setMessage(error instanceof Error ? error.message : String(error)))
      .finally(() => setBusy(false));
  };
  const ask = () => run(async () => setFrom((await getJson<DevState>(`/api/chains/${chain.id}/dev`)).latest.timestamp));
  const jump = () =>
    run(async () => {
      await postDev(`/api/chains/${chain.id}/dev/time`, { to });
      setFrom(null);
      setMessage(`The chain is at ${time(to)} now.`);
    });

  if (from === null) {
    return (
      <>
        <button type="button" className="link" disabled={busy} onClick={ask}>
          Jump there
        </button>
        {message && <span className="muted">{message}</span>}
      </>
    );
  }
  return (
    <span className={styles['confirm']}>
      Move the chain's clock {to < from ? 'back ' : ''}from {time(from)} to {time(to)}, for everybody on it?{' '}
      <button type="button" className="link" disabled={busy} onClick={jump}>
        Jump
      </button>{' '}
      <button type="button" className="link" onClick={() => setFrom(null)}>
        Cancel
      </button>
      {message && <span className="error"> {message}</span>}
    </span>
  );
}

/** A number of a contract that is meant as a date: the number, the date and what can be done with it. */
export function DateValue({ value }: { value: string }) {
  const actions = useContext(DateActionsContext);
  const seconds = secondsOf(value);
  if (seconds === null) return <span className="mono">{value}</span>;
  return (
    <span className={styles['date']}>
      <span className="mono">{value}</span>
      <strong>{time(seconds)}</strong>
      {actions && (
        <button type="button" className="link" onClick={() => actions.use(seconds)}>
          Use for test run
        </button>
      )}
      {actions?.chain && <JumpButton chain={actions.chain} to={seconds} />}
    </span>
  );
}
