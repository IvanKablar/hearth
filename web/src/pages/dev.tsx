import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { parseEther } from 'viem';
import { devToken, getJson, postDev, type Chain, type DevState } from '../api.ts';
import { BlockLink, time, unixOf } from '../format.tsx';
import { clockNote } from '../time.ts';
import { CheckIcon } from '../ui/icons.tsx';
import { Loading } from '../ui/loading.tsx';
import styles from './dev.module.css';

const HOUR = 3600;
const DAY = 24 * HOUR;
const FORWARD = [
  { label: '+1 hour', by: HOUR },
  { label: '+1 day', by: DAY },
  { label: '+30 days', by: 30 * DAY },
  { label: '+1 year', by: 365 * DAY }
];
const BACK = [
  { label: '−1 hour', by: -HOUR },
  { label: '−1 day', by: -DAY },
  { label: '−30 days', by: -30 * DAY }
];

const messageOf = (error: unknown) => (error instanceof Error ? error.message : String(error));

/** Time travel and other controls of a local dev chain. Changing needs the token Hearth was started with. */
export function DevPage({ chain }: { chain: Chain }) {
  const base = `/api/chains/${chain.id}/dev`;
  const [state, setState] = useState<DevState | null>(null);
  const [token, setToken] = useState(devToken.get());
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ text: string; error: boolean } | null>(null);
  const [forwardTo, setForwardTo] = useState('');
  const [backTo, setBackTo] = useState('');
  const [blocks, setBlocks] = useState('1');
  const [balance, setBalance] = useState({ address: '', ether: '' });

  const load = useCallback(() => {
    getJson<DevState>(base)
      .then(setState)
      .catch((error: unknown) => setMessage({ text: messageOf(error), error: true }));
  }, [base]);

  // Opened as /dev#token=…: keep the token in this browser and take it out of the address bar.
  useEffect(() => {
    const given = window.location.hash.match(/^#token=(.+)$/)?.[1];
    if (!given) return;
    const value = decodeURIComponent(given).trim();
    devToken.set(value);
    setToken(value);
    setMessage({ text: 'Token saved in this browser.', error: false });
    window.history.replaceState(null, '', window.location.pathname);
  }, []);

  useEffect(() => {
    load();
    const timer = setInterval(load, 5000);
    return () => clearInterval(timer);
  }, [load]);

  const act = async (what: string, path: string, body: unknown) => {
    setBusy(true);
    setMessage(null);
    try {
      await postDev(`${base}${path}`, body);
      setMessage({ text: what, error: false });
    } catch (error) {
      setMessage({ text: messageOf(error), error: true });
    }
    setBusy(false);
    load();
  };

  const jump = (body: { to?: number; by?: number }, what: string) => void act(what, '/time', body);

  const saveToken = (event: FormEvent) => {
    event.preventDefault();
    devToken.set(token.trim());
    setMessage({ text: 'Token saved in this browser.', error: false });
  };

  if (!chain.capabilities.devControls) return <p className="error">{chain.name} has no dev controls.</p>;
  if (!state) return message ? <p className="error">{message.text}</p> : <Loading what="the dev chain" />;
  const now = state.latest.timestamp;
  const note = clockNote(now, Date.now() / 1000);
  const waypoints = [...state.waypoints].reverse();
  // Read-only: the clock is shown, not changed.
  const jumps = (list: typeof FORWARD, way: 'forward' | 'back') =>
    (state.enabled ? list : []).map(({ label, by }) => (
      <button key={label} type="button" className="quiet" disabled={busy} onClick={() => jump({ by }, `Jumped ${label.slice(1)} ${way}.`)}>
        {label}
      </button>
    ));

  // Without the token nothing here works, so it is asked for first.
  const missing = state.enabled && !devToken.get();
  const tokenSection = !state.enabled ? (
    <p className="notice">Read-only: this Hearth takes no changes, so the clock and the chain stay as they are.</p>
  ) : (
    <section>
      <h2>Dev token</h2>
      <form className={styles['token']} onSubmit={saveToken}>
        <label className="field">
          <span>
            Token {devToken.get() && token === devToken.get() && <span className="pill calm" title="Saved in this browser"><CheckIcon size={14} /> saved</span>}
          </span>
          <input
            type="password"
            value={token}
            onChange={(event) => setToken(event.target.value)}
            autoComplete="off"
            title="From ~/.hearth/dev-token on the machine Hearth runs on, unless HEARTH_DEV_TOKEN is set"
          />
        </label>
        <button type="submit" className="quiet">
          Save
        </button>
      </form>
    </section>
  );

  return (
    <>
      <div className="title">
        <h1>Control panel</h1>
      </div>
      {(missing || !state.enabled) && tokenSection}

      <div className={styles['clock']}>
        <div className={`${styles['side']} ${styles['back']}`} role="group" aria-label="Back">
          {jumps([...BACK].reverse(), 'back')}
        </div>
        <div className={styles['now']}>
          <div className="muted">Chain time</div>
          <div className={`${styles['time']} num`}>{time(now)}</div>
          <div className="muted">
            Block <BlockLink number={state.latest.number} />
            {note && (
              <>
                {' · '}
                <span className={note.endsWith('ahead') ? styles['ahead'] : undefined}>{note.endsWith('ahead') ? `${note} of this computer` : note}</span>
              </>
            )}
          </div>
        </div>
        <div className={styles['side']} role="group" aria-label="Forward">
          {jumps(FORWARD, 'forward')}
        </div>
      </div>

      {message && (
        <p role="status" className={`notice ${styles['message']}${message.error ? ` ${styles['failed']}` : ''}`}>
          {message.text}
        </p>
      )}

      {state.enabled && (
        <>
          <div className={styles['ways']}>
            <section>
              <h2>Back</h2>
              <p className="muted">
                Sets only the clock back; every transaction stays. Block times then run backwards, so contracts that stored a
                time may see an unusual state.
              </p>
              <div className="actions">
                <input type="datetime-local" value={backTo} onChange={(event) => setBackTo(event.target.value)} aria-label="Back to" />
                <button type="button" disabled={busy || !backTo} onClick={() => jump({ to: unixOf(backTo)! }, `Jumped to ${backTo}.`)}>
                  Jump back
                </button>
                <button type="button" className="quiet" disabled={busy} onClick={() => jump({ to: Math.floor(Date.now() / 1000) }, 'Clock set to now.')}>
                  To now
                </button>
              </div>
            </section>
            <section>
              <h2>Forward</h2>
              <p className="muted">
                Moves the clock ahead and mines one block there. Nothing happens in between: no blocks and no
                transactions.
              </p>
              <div className="actions">
                <input type="datetime-local" value={forwardTo} onChange={(event) => setForwardTo(event.target.value)} aria-label="Forward to" />
                <button type="button" disabled={busy || !forwardTo} onClick={() => jump({ to: unixOf(forwardTo)! }, `Jumped to ${forwardTo}.`)}>
                  Jump forward
                </button>
              </div>
            </section>
          </div>

          {state.snapshots && (
            <section>
              <h2>State before a jump</h2>
              <p className="muted narrow">
                Before every jump Hearth saves the whole chain. Going back restores state, blocks and time as they were and
                drops everything that happened after, later waypoints included. Hearth then reads the chain again; backends
                that remember events should be restarted. The node keeps each saved state in its memory, so Hearth keeps at
                most {state.maxWaypoints}: {waypoints.length} saved
                {waypoints.length >= state.maxWaypoints ? '; go back to one before the next jump.' : '.'}
              </p>
              {waypoints.length === 0 ? (
                <p className="muted">No jumps yet.</p>
              ) : (
                <div className="scroll">
                  <table>
                    <thead>
                      <tr>
                        <th>Before the jump to</th>
                        <th>Chain time then</th>
                        <th>Block</th>
                        <th>
                          <span className="unseen">Go back</span>
                        </th>
                      </tr>
                    </thead>
                    <tbody>
                      {waypoints.map((point) => (
                        <tr key={point.id}>
                          <td className="num">{time(point.target)}</td>
                          <td className="num">{time(point.timestamp)}</td>
                          <td>
                            <BlockLink number={point.block} />
                          </td>
                          <td className="right">
                            <button type="button" className="quiet" disabled={busy} onClick={() => void act('Back to the state before that jump.', '/back', { id: point.id })}>
                              Go back to this state
                            </button>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </section>
          )}

          <section>
            <h2>Blocks and balances</h2>
            <div className={styles['forms']}>
              <form
                className="actions"
                onSubmit={(event) => {
                  event.preventDefault();
                  void act(`Mined ${blocks} block(s).`, '/mine', { blocks: Number(blocks) });
                }}
              >
                <input type="number" className={styles['count']} min={1} max={20} value={blocks} onChange={(event) => setBlocks(event.target.value)} aria-label="Blocks" />
                <button type="submit" disabled={busy}>
                  Mine
                </button>
              </form>
              <form
                className="actions"
                onSubmit={(event) => {
                  event.preventDefault();
                  let wei: string;
                  try {
                    wei = parseEther(balance.ether.trim()).toString();
                  } catch {
                    setMessage({ text: 'The amount is not a number of ether.', error: true });
                    return;
                  }
                  void act(`Balance of ${balance.address} set to ${balance.ether} ETH.`, '/balance', { address: balance.address.trim(), wei });
                }}
              >
                <input
                  className={`mono ${styles['address']}`}
                  aria-label="Address"
                  value={balance.address}
                  onChange={(event) => setBalance({ ...balance, address: event.target.value })}
                  placeholder="0x… address"
                  spellCheck={false}
                />
                <input className={styles['amount']} value={balance.ether} onChange={(event) => setBalance({ ...balance, ether: event.target.value })} placeholder="ETH" aria-label="Ether" />
                <button type="submit" disabled={busy}>
                  Set balance
                </button>
              </form>
            </div>
          </section>
        </>
      )}
      {!missing && state.enabled && tokenSection}
    </>
  );
}
