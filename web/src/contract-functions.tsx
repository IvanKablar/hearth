import { useEffect, useState, type FormEvent, type ReactNode } from 'react';
import { parseEther } from 'viem';
import { ApiError, getJson, postDev, postJson, type Chain, type ContractFunction, type Decoded, type ReadResult } from './api.ts';
import { Arguments, TxLink } from './format.tsx';

/** What a function call ended with: values, or an error with the decoded revert when there is one. */
export type CallOutcome = { kind: 'values'; values: Decoded['args'] } | { kind: 'failed'; message: string; revert: Decoded | null } | { kind: 'note'; content: ReactNode };

export function outcomeOf(error: unknown): CallOutcome {
  if (error instanceof ApiError) return { kind: 'failed', message: error.message, revert: (error.body['revert'] as Decoded | null) ?? null };
  return { kind: 'failed', message: error instanceof Error ? error.message : String(error), revert: null };
}

export function Outcome({ outcome }: { outcome: CallOutcome }) {
  if (outcome.kind === 'note') return <div className="outcome">{outcome.content}</div>;
  if (outcome.kind === 'values') {
    return (
      <div className="outcome">
        <Arguments decoded={{ name: '', signature: '', args: outcome.values }} />
      </div>
    );
  }
  return (
    <div className="revert">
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

/** Arrays and structs are typed as JSON; the placeholder says so. */
const placeholderOf = (type: string) => (type.endsWith(']') || type.startsWith('(') ? `${type} as JSON` : type);

/** One function: a field per argument, a button, and what the call returned. */
export function FunctionForm({
  fn,
  action,
  extra,
  run
}: {
  fn: ContractFunction;
  action: string;
  /** Further fields, e.g. the sender of a transaction. */
  extra?: ReactNode;
  run: (args: string[]) => Promise<CallOutcome>;
}) {
  const [args, setArgs] = useState<string[]>(() => fn.inputs.map(() => ''));
  const [state, setState] = useState<{ busy: boolean; outcome: CallOutcome | null }>({ busy: false, outcome: null });

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    setState({ busy: true, outcome: null });
    setState({ busy: false, outcome: await run(args).catch(outcomeOf) });
  };

  return (
    <details className="fn">
      <summary>
        <span className="mono">{fn.name}</span>
        <span className="muted mono">
          ({fn.inputs.map((input) => input.type).join(', ')})
          {fn.outputs.length > 0 && ` → ${fn.outputs.map((output) => output.type).join(', ')}`}
        </span>
        {fn.stateMutability === 'payable' && <span className="tag">payable</span>}
      </summary>
      <form onSubmit={(event) => void submit(event)}>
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
        <button type="submit" disabled={state.busy}>
          {state.busy ? '…' : action}
        </button>
      </form>
      {state.outcome && <Outcome outcome={state.outcome} />}
    </details>
  );
}

/** The reading functions of a verified contract, called against the latest state. */
export function ReadFunctions({ chain, address, functions }: { chain: Chain; address: string; functions: ContractFunction[] }) {
  const [all, setAll] = useState<{ fn: ContractFunction; outcome: CallOutcome }[] | null>(null);
  const read = async (fn: ContractFunction, args: string[]): Promise<CallOutcome> => {
    const { outputs } = await postJson<ReadResult>(`/api/chains/${chain.id}/addresses/${address}/read`, JSON.stringify({ signature: fn.signature, args }));
    return { kind: 'values', values: outputs };
  };
  const withoutInputs = functions.filter((fn) => fn.inputs.length === 0);

  const readAll = async () => {
    setAll(await Promise.all(withoutInputs.map(async (fn) => ({ fn, outcome: await read(fn, []).catch(outcomeOf) }))));
  };

  if (functions.length === 0) return <p className="muted">This contract has no reading functions.</p>;
  return (
    <>
      {withoutInputs.length > 0 && (
        <p>
          <button type="button" className="quiet" onClick={() => void readAll()}>
            Read all {withoutInputs.length} without arguments
          </button>
        </p>
      )}
      {all && (
        <div className="scroll">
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
      )}
      <div className="fns">
        {functions.map((fn) => (
          <FunctionForm key={fn.signature} fn={fn} action="Read" run={(args) => read(fn, args)} />
        ))}
      </div>
    </>
  );
}

/** One writing function with the ether it sends, if it takes any. */
function WriteForm({ chain, address, fn, from }: { chain: Chain; address: string; fn: ContractFunction; from: string }) {
  const [ether, setEther] = useState('');
  const run = async (args: string[]): Promise<CallOutcome> => {
    const value = ether.trim() ? parseEther(ether.trim()).toString() : undefined;
    const { hash } = await postDev<{ hash: string }>(`/api/chains/${chain.id}/addresses/${address}/write`, {
      signature: fn.signature,
      args,
      from: from.trim(),
      ...(value ? { value } : {})
    });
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
  return <FunctionForm fn={fn} action="Send" extra={extra} run={run} />;
}

/**
 * The writing functions of a verified contract on a dev chain. Each call is tried first and sent only when it
 * would not revert; it goes out from an account of the node or, impersonated, from any address.
 */
export function WriteFunctions({ chain, address, functions }: { chain: Chain; address: string; functions: ContractFunction[] }) {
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
      <label className="field sender">
        <span>From</span>
        <input list="hearth-accounts" value={from} onChange={(event) => setFrom(event.target.value)} placeholder="0x… sender" spellCheck={false} />
        <datalist id="hearth-accounts">
          {accounts.map((account) => (
            <option key={account} value={account} />
          ))}
        </datalist>
      </label>
      <p className="muted narrow">
        Any address can send on Anvil (impersonation); it needs ether for the gas, which the control panel can give it.
        Sending needs the dev token saved in the control panel.
      </p>
      <div className="fns">
        {functions.map((fn) => (
          <WriteForm key={fn.signature} chain={chain} address={address} fn={fn} from={from} />
        ))}
      </div>
    </>
  );
}
