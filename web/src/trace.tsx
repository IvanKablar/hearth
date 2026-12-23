import { useEffect, useState } from 'react';
import { getJson, type CallFrame, type Chain } from './api.ts';
import { AddressLink, Arguments, ether, SourceLink } from './format.tsx';
import styles from './trace.module.css';

/** Why the call failed, decoded when possible. */
export function RevertReason({ frame }: { frame: CallFrame }) {
  if (!frame.error) return null;
  const where = frame.revertSource && frame.to && (
    <span className="muted">
      {' '}
      at <SourceLink at={frame.revertSource} address={frame.to} />
    </span>
  );
  if (!frame.revert) {
    return (
      <div className={styles['revert']}>
        <strong>{frame.error}</strong>
        {where}
        {frame.output && frame.output !== '0x' && <span className="mono muted"> {frame.output.slice(0, 74)}…</span>}
      </div>
    );
  }
  const message = frame.revert.name === 'Error' ? frame.revert.args[0]?.value : null;
  return (
    <div className={styles['revert']}>
      <strong>{typeof message === 'string' ? `“${message}”` : frame.revert.signature}</strong>
      {where}
      {typeof message !== 'string' && frame.revert.args.length > 0 && <Arguments decoded={frame.revert} />}
    </div>
  );
}

/** One call with the calls it made. */
function Frame({ frame }: { frame: CallFrame }) {
  // The input of a creation is code, not a function to call.
  const calls = !frame.type.startsWith('CREATE') && frame.input.length >= 10;
  const callName = frame.call ? frame.call.name : calls ? frame.input.slice(0, 10) : null;
  return (
    <li className={frame.error ? `${styles['frame']} ${styles['failed']}` : styles['frame']}>
      <div className={styles['head']}>
        <span className="tag">{frame.type}</span>{' '}
        {frame.to ? <AddressLink address={frame.to} /> : <span className="muted">new contract</span>}
        {frame.contract && <span className="muted"> {frame.contract}</span>}
        {callName && <span className="mono">.{callName}()</span>}
        {frame.source && frame.to && (
          <span className="muted">
            {' '}
            · <SourceLink at={frame.source} address={frame.to} />
          </span>
        )}
        {frame.value !== '0' && <span className="num"> · {ether(frame.value)}</span>}
        <span className="muted num"> · {BigInt(frame.gasUsed).toLocaleString()} gas</span>
      </div>
      {frame.call && frame.call.args.length > 0 && <Arguments decoded={frame.call} />}
      <RevertReason frame={frame} />
      {frame.calls.length > 0 && (
        <ul className={styles['frames']}>
          {frame.calls.map((inner, i) => (
            <Frame key={i} frame={inner} />
          ))}
        </ul>
      )}
    </li>
  );
}

/** A call with everything it called, as a tree. */
export function CallTree({ frame }: { frame: CallFrame }) {
  return (
    <ul className={`${styles['frames']} ${styles['root']}`}>
      <Frame frame={frame} />
    </ul>
  );
}

/** The call tree of a transaction, loaded from the node. Loads at once for failed transactions. */
export function Trace({ chain, hash, failed }: { chain: Chain; hash: string; failed: boolean }) {
  const [trace, setTrace] = useState<CallFrame | null>(null);
  const [state, setState] = useState<'idle' | 'loading' | 'error'>('idle');
  const [message, setMessage] = useState('');

  const load = () => {
    setState('loading');
    getJson<{ trace: CallFrame }>(`/api/chains/${chain.id}/transactions/${hash}/trace`)
      .then(({ trace: loaded }) => {
        setTrace(loaded);
        setState('idle');
      })
      .catch((error: unknown) => {
        setMessage(error instanceof Error ? error.message : String(error));
        setState('error');
      });
  };

  useEffect(() => {
    if (failed) load();
    // Once per transaction; the page is mounted anew for every transaction.
  }, []);

  if (trace) {
    return <CallTree frame={trace} />;
  }
  if (state === 'loading') return <p className="muted">Asking the node for the call trace…</p>;
  if (state === 'error') return <p className="error">{message}</p>;
  return (
    <button type="button" className="quiet" onClick={load}>
      Show call trace
    </button>
  );
}
