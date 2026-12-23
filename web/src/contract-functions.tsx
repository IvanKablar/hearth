import { useEffect, useState, type FormEvent, type ReactNode } from 'react';
import { parseEther } from 'viem';
import { ApiError, getJson, postDev, postJson, type Chain, type ContractFunction, type Decoded, type ReadResult, type TestRun } from './api.ts';
import styles from './contract-functions.module.css';
import { Arguments, SourceLink, time, TxLink } from './format.tsx';
import { CallTree, RevertReason } from './trace.tsx';
import traceStyles from './trace.module.css';

/** What a function call ended with: values, or an error with the decoded revert when there is one. */
export type CallOutcome = { kind: 'values'; name: string; values: Decoded['args'] } | { kind: 'failed'; message: string; revert: Decoded | null } | { kind: 'note'; content: ReactNode };

export function outcomeOf(error: unknown): CallOutcome {
  if (error instanceof ApiError) return { kind: 'failed', message: error.message, revert: (error.body['revert'] as Decoded | null) ?? null };
  return { kind: 'failed', message: error instanceof Error ? error.message : String(error), revert: null };
}

export function Outcome({ outcome }: { outcome: CallOutcome }) {
  if (outcome.kind === 'note') return <div>{outcome.content}</div>;
  if (outcome.kind === 'values') {
    return <Arguments decoded={{ name: outcome.name, signature: '', args: outcome.values }} />;
  }
  return (
    <div className={traceStyles['revert']}>
      {outcome.revert ? (
        <>
          <strong>{outcome.revert.signature}</strong>
          <Arguments decoded={outcome.revert} />
        </>
      ) : (
        <strong>{outcome.message}</strong>
      )}
    </div>
  );
}

/** The time calls run at, for all functions of the page: a date, or now when empty. Nothing on the chain moves. */
export function AsOf({ value, onChange }: { value: string; onChange: (value: string) => void }) {
  return (
    <>
      <div className={styles['asOf']}>
        <label>
          <span>As if it were</span>
          <input type="datetime-local" value={value} onChange={(event) => onChange(event.target.value)} />
        </label>
        {value ? (
          <button type="button" className="quiet" onClick={() => onChange('')}>
            Back to now
          </button>
        ) : (
          <span className="muted">now</span>
        )}
      </div>
      <p className={styles['hint']}>
        Reads and test runs see this block time; the chain itself stays as it is. They run against today's state: what would
        have to happen on the chain until then is missing.
      </p>
    </>
  );
}

/** What a writing function would do: its return values or the reason it fails, and every call it makes. */
function TestRunResult({ run, at }: { run: TestRun; at: number | null }) {
  return (
    <div className={run.success ? `${styles['run']} ${styles['ok']}` : styles['run']}>
      <p>
        <strong>{run.success ? 'Would succeed' : 'Would fail'}</strong> {at === null ? 'now' : `at ${time(at)}`}
        <span className="muted"> · nothing was sent</span>
      </p>
      <RevertReason frame={run.trace} />
      {run.outputs.length > 0 && <Arguments decoded={{ name: '', signature: '', args: run.outputs }} />}
      <details>
        <summary>Call tree</summary>
        <CallTree frame={run.trace} />
      </details>
    </div>
  );
}

/** Arrays and structs are typed as JSON; the placeholder says so. */
const placeholderOf = (type: string) => (type.endsWith(']') || type.startsWith('(') ? `${type} as JSON` : type);

/** One function: a field per argument, a button, and what the call returned. */
export function FunctionForm({
  fn,
  action,
  extra,
  run,
  testRun,
  at
}: {
  fn: ContractFunction;
  action: string;
  /** Further fields, e.g. the sender of a transaction. */
  extra?: ReactNode;
  run: (args: string[]) => Promise<CallOutcome>;
  /** Tries the call without sending it; its button comes first. */
  testRun?: (args: string[]) => Promise<CallOutcome>;
  /** The time `run` sees. A new one clears the answer, which would be mistaken for the new time's. */
  at?: number | null;
}) {
  const [args, setArgs] = useState<string[]>(() => fn.inputs.map(() => ''));
  const [state, setState] = useState<{ busy: boolean; outcome: CallOutcome | null }>({ busy: false, outcome: null });
  useEffect(() => setState({ busy: false, outcome: null }), [at]);

  const start = async (call: (args: string[]) => Promise<CallOutcome>) => {
    setState({ busy: true, outcome: null });
    setState({ busy: false, outcome: await call(args).catch(outcomeOf) });
  };

  return (
    <details className={styles['fn']}>
      <summary>
        <span className={styles['name']}>{fn.name}</span>
        <span className="muted mono">
          ({fn.inputs.map((input) => input.type).join(', ')})
          {fn.outputs.length > 0 && ` → ${fn.outputs.map((output) => output.type).join(', ')}`}
        </span>
        {fn.stateMutability === 'payable' && <span className="tag">payable</span>}
        {fn.source && (
          <span className="muted">
            {' '}
            · <SourceLink at={fn.source} />
          </span>
        )}
      </summary>
      <div className={styles['body']}>
        <form
          className={styles['form']}
          onSubmit={(event: FormEvent) => {
            event.preventDefault();
            void start(run);
          }}
        >
          {fn.inputs.map((input, i) => (
            <label key={i} className="field">
              <span className="mono">{input.name}</span>
              <input
                value={args[i]}
                onChange={(event) => setArgs(args.map((value, j) => (j === i ? event.target.value : value)))}
                placeholder={placeholderOf(input.type)}
                spellCheck={false}
              />
            </label>
          ))}
          {extra}
          <div className="actions">
            {testRun && (
              <button type="button" className="quiet" disabled={state.busy} onClick={() => void start(testRun)}>
                Test run
              </button>
            )}
            <button type="submit" className={testRun ? undefined : 'quiet'} disabled={state.busy}>
              {state.busy ? '…' : action}
            </button>
          </div>
        </form>
        {state.outcome && (
          <div className={styles['outcome']} role="status">
            <Outcome outcome={state.outcome} />
          </div>
        )}
      </div>
    </details>
  );
}

/** Shorter lists are quicker to read than to filter. */
const FILTER_FROM = 9;

/** The functions of a contract, with a filter by name when there are many. */
function FunctionList({ functions, tools, answers, children }: { functions: ContractFunction[]; tools?: ReactNode; answers?: ReactNode; children: (fn: ContractFunction) => ReactNode }) {
  const [filter, setFilter] = useState('');
  const wanted = filter.trim().toLowerCase();
  const many = functions.length >= FILTER_FROM;
  // Hidden rather than removed: what was typed into a form or answered stays.
  const shown = (fn: ContractFunction) => fn.name.toLowerCase().includes(wanted);
  return (
    <>
      {(many || tools) && (
        <div className={styles['tools']}>
          {many && (
            <input type="search" value={filter} onChange={(event) => setFilter(event.target.value)} placeholder={`Filter ${functions.length} functions`} aria-label="Filter functions" />
          )}
          {tools}
        </div>
      )}
      {answers}
      <div className={styles['list']}>
        {functions.map((fn) => (
          <div key={fn.signature} hidden={!shown(fn)}>
            {children(fn)}
          </div>
        ))}
      </div>
      {!functions.some(shown) && <p className="muted">No function is called like that.</p>}
    </>
  );
}

/** The reading functions of a verified contract, called against the latest state, as of `at` (unix seconds) or now. */
export function ReadFunctions({ chain, address, functions, at }: { chain: Chain; address: string; functions: ContractFunction[]; at: number | null }) {
  const [all, setAll] = useState<{ fn: ContractFunction; outcome: CallOutcome }[] | null>(null);
  const read = async (fn: ContractFunction, args: string[]): Promise<CallOutcome> => {
    const body = { signature: fn.signature, args, ...(at === null ? {} : { timestamp: at }) };
    const { outputs } = await postJson<ReadResult>(`/api/chains/${chain.id}/addresses/${address}/read`, JSON.stringify(body));
    return { kind: 'values', name: fn.name, values: outputs };
  };
  useEffect(() => setAll(null), [at]);
  const withoutInputs = functions.filter((fn) => fn.inputs.length === 0);

  const readAll = async () => {
    setAll(await Promise.all(withoutInputs.map(async (fn) => ({ fn, outcome: await read(fn, []).catch(outcomeOf) }))));
  };

  if (functions.length === 0) return <p className="muted">This contract has no reading functions.</p>;
  return (
    <FunctionList
      functions={functions}
      tools={
        withoutInputs.length > 0 && (
          <button type="button" className="quiet" onClick={() => void readAll()}>
            Read all {withoutInputs.length} without arguments
          </button>
        )
      }
      answers={
        all && (
          <div className={`scroll ${styles['values']}`}>
            <table>
              <tbody>
                {all.map(({ fn, outcome }) => (
                  <tr key={fn.signature}>
                    <td className="mono">{fn.name}</td>
                    <td className="wrap">
                      <Outcome outcome={outcome} />
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )
      }
    >
      {(fn) => <FunctionForm key={fn.signature} fn={fn} action="Read" run={(args) => read(fn, args)} at={at} />}
    </FunctionList>
  );
}

/** One writing function with the ether it sends, if it takes any. */
function WriteForm({ chain, address, fn, from, at }: { chain: Chain; address: string; fn: ContractFunction; from: string; at: number | null }) {
  const [ether, setEther] = useState('');
  const path = `/api/chains/${chain.id}/addresses/${address}`;
  const callOf = (args: string[]) => {
    const value = ether.trim() ? parseEther(ether.trim()).toString() : undefined;
    return { signature: fn.signature, args, from: from.trim(), ...(value ? { value } : {}) };
  };
  const testRun = async (args: string[]): Promise<CallOutcome> => {
    const result = await postJson<TestRun>(`${path}/test-run`, JSON.stringify({ ...callOf(args), ...(at === null ? {} : { timestamp: at }) }));
    return { kind: 'note', content: <TestRunResult run={result} at={at} /> };
  };
  const run = async (args: string[]): Promise<CallOutcome> => {
    const { hash } = await postDev<{ hash: string }>(`${path}/write`, callOf(args));
    return {
      kind: 'note',
      content: (
        <>
          Sent: <TxLink hash={hash} />
        </>
      )
    };
  };
  const extra =
    fn.stateMutability === 'payable' ? (
      <label className="field">
        <span>value (ETH)</span>
        <input value={ether} onChange={(event) => setEther(event.target.value)} placeholder="0" />
      </label>
    ) : undefined;
  // Read-only: only the test run, which sends nothing.
  if (chain.readOnly) return <FunctionForm fn={fn} action="Test run" extra={extra} run={testRun} />;
  return <FunctionForm fn={fn} action="Send now" extra={extra} run={run} testRun={testRun} />;
}

/**
 * The writing functions of a verified contract on a dev chain. A test run sees the time `at` and sends nothing; sending
 * always happens now. Each call is tried first and sent only when it would not revert; it goes out from an account of the node or, impersonated, from any address.
 */
export function WriteFunctions({ chain, address, functions, at }: { chain: Chain; address: string; functions: ContractFunction[]; at: number | null }) {
  const [accounts, setAccounts] = useState<string[]>([]);
  const [from, setFrom] = useState('');

  useEffect(() => {
    getJson<{ accounts: string[] }>(`/api/chains/${chain.id}/dev/accounts`)
      .then(({ accounts: found }) => {
        setAccounts(found);
        setFrom((current) => current || found[0] || '');
      })
      .catch(() => setAccounts([]));
  }, [chain]);

  if (functions.length === 0) return <p className="muted">This contract has no writing functions.</p>;
  return (
    <>
      <label className={`field ${styles['sender']}`}>
        <span>From</span>
        <input list="hearth-accounts" value={from} onChange={(event) => setFrom(event.target.value)} placeholder="0x… sender" spellCheck={false} />
        <datalist id="hearth-accounts">
          {accounts.map((account) => (
            <option key={account} value={account} />
          ))}
        </datalist>
      </label>
      <p className={styles['hint']}>
        {chain.readOnly
          ? 'This Hearth is read-only: a test run shows what a call would do, from any address and at any time; nothing is sent.'
          : 'Any address can send on Anvil (impersonation); it needs ether for the gas, which the control panel can give it. Sending needs the dev token saved in the control panel; a test run does not.'}
      </p>
      <FunctionList functions={functions}>
        {(fn) => <WriteForm key={fn.signature} chain={chain} address={address} fn={fn} from={from} at={at} />}
      </FunctionList>
    </>
  );
}
