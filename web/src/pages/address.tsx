import { Fragment, useContext, useEffect, useMemo, useState, type ChangeEvent } from 'react';
import { devToken, getJson, postJson, type AddressDetails, type Chain, type Contract, type ContractFunctions, type ContractSources, type FunctionGas, type LogPage, type StorageVariable, type StorageView, type TokenBalances, type TransferPage, type Transaction } from '../api.ts';
import { AsOf, ReadFunctions, WriteFunctions } from '../contract-functions.tsx';
import { DateActionsContext, type DateActions } from '../date-value.tsx';
import { inputValueOf } from '../dates.ts';
import { AddressLink, BlockLink, ether, EventDetails, LabelsContext, tokenAmount, TokenLink, TxLink, unixOf, Value, Verified } from '../format.tsx';
import { Link, useQuery } from '../router.tsx';
import { TransactionTable } from '../transaction-table.tsx';
import { TransferTable } from '../transfer-table.tsx';
import { AddressMark } from '../ui/address-mark.tsx';
import { Copy } from '../ui/copy.tsx';
import { SourceView } from '../source-view.tsx';
import { Loading } from '../ui/loading.tsx';
import { SectionNav } from '../ui/section-nav.tsx';
import styles from './address.module.css';

const PAGE = 25;

const messageOf = (error: unknown) => (error instanceof Error ? error.message : String(error));

/** Upload of a Foundry or Hardhat artifact; the server compares it with the deployed code. */
function VerifyForm({ chain, address, onVerified }: { chain: Chain; address: string; onVerified: (c: Contract) => void }) {
  const [state, setState] = useState<{ busy: boolean; message: string }>({ busy: false, message: '' });

  const upload = async (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    event.target.value = '';
    if (!file) return;
    setState({ busy: true, message: `Comparing ${file.name} with the deployed code…` });
    try {
      const path = `/api/chains/${chain.id}/contracts/${address}/verification`;
      onVerified(await postJson<Contract>(path, await file.text(), { 'x-hearth-dev-token': devToken.get() }));
      setState({ busy: false, message: '' });
    } catch (error) {
      setState({ busy: false, message: messageOf(error) });
    }
  };

  if (chain.readOnly) {
    return (
      <div className={styles['verify']}>
        <p>Not verified. This Hearth is read-only: it verifies only against the builds it was started with.</p>
      </div>
    );
  }
  return (
    <div className={styles['verify']}>
      <p>
        Not verified. Choose the contract's artifact: <span className="mono">out/X.sol/X.json</span> (Foundry) or{' '}
        <span className="mono">artifacts/contracts/X.sol/X.json</span> (Hardhat). Hearth compares its compiled code with
        the deployed code; nothing is compiled and the file stays on this machine. Uploading needs the dev token saved
        in the control panel.
      </p>
      <label className={styles['file']}>
        <input type="file" accept=".json,application/json" onChange={(e) => void upload(e)} disabled={state.busy} />
        <span>Choose artifact…</span>
      </label>
      {state.message && <p className={state.busy ? 'muted' : 'error'}>{state.message}</p>}
    </div>
  );
}

/** State variables as table rows, struct members indented below their struct. */
function StorageRows({ variables, depth = 0 }: { variables: StorageVariable[]; depth?: number }) {
  return (
    <>
      {variables.map((variable) => (
        <Fragment key={`${variable.slot}-${variable.offset}-${variable.label}`}>
          <tr>
            <td className="mono" style={{ paddingLeft: `${1 + depth * 1.25}rem` }}>
              {variable.label}
            </td>
            <td className="mono muted">{variable.type}</td>
            <td className="wrap">
              {variable.value !== null && <Value value={typeof variable.value === 'boolean' ? variable.value : String(variable.value)} name={variable.label} type={variable.type} />}
              {variable.note && <span className="muted"> {variable.note}</span>}
            </td>
            <td className="num muted">
              {variable.slot}
              {variable.offset > 0 && `:${variable.offset}`}
            </td>
          </tr>
          {variable.members && <StorageRows variables={variable.members} depth={depth + 1} />}
        </Fragment>
      ))}
    </>
  );
}

export function AddressPage({ chain, address }: { chain: Chain; address: string }) {
  const [details, setDetails] = useState<AddressDetails | null>(null);
  const [transactions, setTransactions] = useState<Transaction[]>([]);
  const [transfers, setTransfers] = useState<TransferPage | null>(null);
  const [error, setError] = useState('');
  const [functions, setFunctions] = useState<ContractFunctions | null>(null);
  const [asOf, setAsOf] = useState('');
  const [holdings, setHoldings] = useState<TokenBalances | null>(null);
  const [events, setEvents] = useState<LogPage | null>(null);
  const [gas, setGas] = useState<FunctionGas[] | null>(null);
  const [storageView, setStorageView] = useState<StorageView | null>(null);
  const [storageError, setStorageError] = useState('');
  const [sources, setSources] = useState<ContractSources | null>(null);
  const [sourcesError, setSourcesError] = useState('');
  const query = useQuery();
  const [focusPath, focusLine] = [query.get('source'), Number(query.get('line'))];
  // A link to a place in the sources: from a function, a call or a revert.
  const focus = useMemo(() => (focusPath && focusLine > 0 ? { path: focusPath, line: focusLine } : null), [focusPath, focusLine]);
  const name = useContext(LabelsContext)[address.toLowerCase()];
  const base = `/api/chains/${chain.id}/addresses/${address}`;
  const verified = details?.contract?.address ?? null;

  const loadSources = () => {
    setSourcesError('');
    getJson<ContractSources>(`${base}/sources`)
      .then(setSources)
      .catch((e: unknown) => setSourcesError(messageOf(e)));
  };

  useEffect(() => {
    if (!focus || !verified) return;
    if (!sources) loadSources();
    document.getElementById('source')?.scrollIntoView();
    // Once per place linked to; the sources stay loaded.
  }, [focus, verified]);

  useEffect(() => {
    setFunctions(null);
    if (!verified) return;
    getJson<ContractFunctions>(`${base}/functions`)
      .then(setFunctions)
      .catch(() => setFunctions(null));
  }, [base, verified]);

  useEffect(() => {
    setDetails(null);
    setError('');
    getJson<AddressDetails>(`${base}?limit=${PAGE}`)
      .then((loaded) => {
        setDetails(loaded);
        setTransactions(loaded.transactions);
      })
      .catch((e: unknown) => setError(messageOf(e)));
    getJson<TransferPage>(`${base}/token-transfers?limit=${PAGE}`)
      .then(setTransfers)
      .catch(() => setTransfers(null));
    getJson<TokenBalances>(`${base}/token-balances`)
      .then(setHoldings)
      .catch(() => setHoldings(null));
  }, [base]);

  // Events and functions are named with the contract's ABI, so they load again once it is verified.
  useEffect(() => {
    getJson<LogPage>(`${base}/logs?limit=${PAGE}`)
      .then(setEvents)
      .catch(() => setEvents(null));
    getJson<FunctionGas[]>(`${base}/gas`)
      .then(setGas)
      .catch(() => setGas(null));
  }, [base, verified]);

  const olderEvents = () => {
    if (!events?.next) return;
    getJson<LogPage>(`${base}/logs?limit=${PAGE}&before=${events.next}`)
      .then((page) => setEvents({ logs: [...events.logs, ...page.logs], next: page.next }))
      .catch((e: unknown) => setError(messageOf(e)));
  };

  const olderTransactions = () => {
    if (!details?.next) return;
    getJson<AddressDetails>(`${base}?limit=${PAGE}&before=${details.next}`)
      .then((loaded) => {
        setDetails({ ...details, next: loaded.next });
        setTransactions((current) => [...current, ...loaded.transactions]);
      })
      .catch((e: unknown) => setError(messageOf(e)));
  };

  const olderTransfers = () => {
    if (!transfers?.next) return;
    getJson<TransferPage>(`${base}/token-transfers?limit=${PAGE}&before=${transfers.next}`)
      .then((loaded) =>
        setTransfers({
          transfers: [...transfers.transfers, ...loaded.transfers],
          next: loaded.next,
          tokens: { ...transfers.tokens, ...loaded.tokens }
        })
      )
      .catch((e: unknown) => setError(messageOf(e)));
  };

  const dateActions = useMemo<DateActions>(
    () => ({
      chain: chain.capabilities.devControls && !chain.readOnly ? chain : null,
      use: (seconds) => {
        setAsOf(inputValueOf(seconds));
        // Once the new date is on the page: where the test runs are.
        requestAnimationFrame(() => document.getElementById('write-contract')?.scrollIntoView({ behavior: 'smooth' }));
      }
    }),
    [chain]
  );

  if (error) return <p className="error">{error}</p>;
  if (!details) return <Loading what="address" />;
  const { account, contract } = details;
  const showGas = account?.isContract && gas && gas.length > 0;
  const showBalances = holdings && holdings.balances.length > 0;
  const showTransfers = transfers && transfers.transfers.length > 0;
  const showEvents = events && events.logs.length > 0;
  const sections = [
    { id: 'source', name: 'Source', shown: contract },
    { id: 'read', name: 'Read', shown: functions },
    { id: 'storage', name: 'Storage', shown: functions },
    { id: 'write-contract', name: 'Write', shown: functions && chain.capabilities.devControls },
    { id: 'transactions', name: 'Transactions', shown: true },
    { id: 'gas', name: 'Gas', shown: showGas },
    { id: 'events', name: 'Events', shown: showEvents },
    { id: 'balances', name: 'Token balances', shown: showBalances },
    { id: 'transfers', name: 'Token transfers', shown: showTransfers }
  ].filter((section) => section.shown);

  return (
    <DateActionsContext.Provider value={dateActions}>
      <div className="title">
        <AddressMark address={details.address} size={36} />
        <h1>{name ?? contract?.name ?? (account?.isContract ? 'Contract' : 'Address')}</h1>
        {contract && <Verified match={contract.match} />}
        {details.tokenStandard && <span className="tag">{details.tokenStandard}</span>}
      </div>
      <dl className="facts">
        <dt>Address</dt>
        <dd className="mono">
          {details.address} <Copy text={details.address} what="address" />
        </dd>
        {account ? (
          <>
            <dt>Balance</dt>
            <dd className="num">
              {ether(account.balance)} <span className="muted">now</span>
            </dd>
            {!account.isContract && (
              <>
                <dt>Sent</dt>
                <dd className="num">
                  {account.nonce} {account.nonce === 1 ? 'transaction' : 'transactions'}
                </dd>
              </>
            )}
          </>
        ) : (
          <>
            <dt>State</dt>
            <dd className="muted">The node cannot be reached; balance unknown.</dd>
          </>
        )}
        {details.creation && (
          <>
            <dt>Created by</dt>
            <dd>
              <AddressLink address={details.creation.creator} />
              {!details.creation.direct && <span className="muted"> (contract)</span>} in <TxLink hash={details.creation.transactionHash} />
            </dd>
          </>
        )}
        {contract && (
          <>
            <dt>Contract</dt>
            <dd>
              {name && <strong className="label">{contract.name} </strong>}
              <span className="mono">{contract.sourcePath}</span>
              {contract.compiler && <span className="muted"> · solc {contract.compiler}</span>}
            </dd>
          </>
        )}
        {details.tokenStandard && (
          <>
            <dt>Token</dt>
            <dd>
              <Link to={`/token/${details.address}`}>Holders and transfers</Link>
            </dd>
          </>
        )}
      </dl>
      {account?.isContract && !contract && (
        <VerifyForm chain={chain} address={details.address} onVerified={(verified) => setDetails({ ...details, contract: verified })} />
      )}

      <SectionNav sections={sections} />

      {contract && (
        <section>
          <h2 id="source">Source</h2>
          {sources ? (
            <SourceView sources={sources} focus={focus} />
          ) : (
            <>
              <button type="button" className="quiet" onClick={loadSources}>
                Show the source code
              </button>
              {sourcesError && <p className="error">{sourcesError}</p>}
            </>
          )}
        </section>
      )}

      {functions && (
        <section>
          <h2 id="read">Read contract</h2>
          <AsOf value={asOf} onChange={setAsOf} />
          <ReadFunctions chain={chain} address={details.address} functions={functions.reads} at={unixOf(asOf)} />
        </section>
      )}

      {functions && (
        <section>
          <h2 id="storage">Storage</h2>
          {!storageView ? (
            <>
              <button
                type="button"
                className="quiet"
                onClick={() => {
                  setStorageError('');
                  getJson<StorageView>(`${base}/storage`)
                    .then(setStorageView)
                    .catch((e: unknown) => setStorageError(messageOf(e)));
                }}
              >
                Read the state variables
              </button>
              {storageError && <p className="error">{storageError}</p>}
            </>
          ) : !storageView.layout ? (
            <p className="muted narrow">
              The build gave no storage layout. Foundry: <span className="mono">extra_output = ["storageLayout"]</span>;
              Hardhat: add <span className="mono">storageLayout</span> to the <span className="mono">outputSelection</span>.
            </p>
          ) : (
            <div className="scroll">
              <table>
                <thead>
                  <tr>
                    <th>Variable</th>
                    <th>Type</th>
                    <th>Value now</th>
                    <th>Slot</th>
                  </tr>
                </thead>
                <tbody>
                  <StorageRows variables={storageView.variables} />
                </tbody>
              </table>
            </div>
          )}
        </section>
      )}

      {functions && chain.capabilities.devControls && (
        <section>
          <h2 id="write-contract">Write contract</h2>
          <AsOf value={asOf} onChange={setAsOf} />
          <WriteFunctions chain={chain} address={details.address} functions={functions.writes} at={unixOf(asOf)} />
        </section>
      )}

      <section>
        <h2 id="transactions">Transactions</h2>
        <TransactionTable transactions={transactions} current={details.address} />
        {details.next && (
          <button type="button" className="quiet" onClick={olderTransactions}>
            Load older transactions
          </button>
        )}
      </section>

      {showGas && (
        <section>
          <h2 id="gas">
            Gas per function <span className="muted">of transactions sent straight to this contract</span>
          </h2>
          <div className="scroll">
            <table>
              <thead>
                <tr>
                  <th>Function</th>
                  <th className="right">Calls</th>
                  <th className="right">Reverted</th>
                  <th className="right">Average gas</th>
                  <th className="right">Most gas</th>
                </tr>
              </thead>
              <tbody>
                {gas.map((row) => (
                  <tr key={row.selector}>
                    <td className="mono">{row.function ?? (row.selector === '0x' ? 'plain transfer' : row.selector)}</td>
                    <td className="right num">{row.calls}</td>
                    <td className={`right num${row.reverted > 0 ? ' error' : ' muted'}`}>{row.reverted}</td>
                    <td className="right num">{BigInt(row.averageGas).toLocaleString()}</td>
                    <td className="right num">{BigInt(row.maxGas).toLocaleString()}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      )}

      {showEvents && (
        <section>
          <h2 id="events">Events</h2>
          <div className="scroll">
            <table>
              <thead>
                <tr>
                  <th>Block</th>
                  <th>Transaction</th>
                  <th>Event</th>
                </tr>
              </thead>
              <tbody>
                {events.logs.map((log) => (
                  <tr key={`${log.blockNumber}-${log.index}`}>
                    <td>
                      <BlockLink number={log.blockNumber} />
                    </td>
                    <td>
                      <TxLink hash={log.transactionHash} />
                    </td>
                    <td className="wrap">
                      <EventDetails log={log} />
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {events.next && (
            <button type="button" className="quiet" onClick={olderEvents}>
              Load older events
            </button>
          )}
        </section>
      )}

      {showBalances && (
        <section>
          <h2 id="balances">Token balances</h2>
          <div className="scroll">
            <table>
              <thead>
                <tr>
                  <th>Token</th>
                  <th>Standard</th>
                  <th className="right">Held</th>
                </tr>
              </thead>
              <tbody>
                {holdings.balances.map((held) => {
                  const info = holdings.tokens[held.token];
                  return (
                    <tr key={`${held.token}-${held.tokenId ?? ''}`}>
                      <td>
                        <TokenLink token={held.token} info={info} /> {info?.name && <span className="muted">{info.name}</span>}
                      </td>
                      <td className="muted">{held.standard}</td>
                      <td className="right num">
                        {held.standard === 'ERC-721'
                          ? `${held.balance} ${held.balance === '1' ? 'token' : 'tokens'}`
                          : tokenAmount({ standard: held.standard, value: held.balance, tokenId: held.tokenId }, info)}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </section>
      )}

      {showTransfers && (
        <section>
          <h2 id="transfers">Token transfers</h2>
          <TransferTable transfers={transfers.transfers} tokens={transfers.tokens} current={details.address} />
          {transfers.next && (
            <button type="button" className="quiet" onClick={olderTransfers}>
              Load older token transfers
            </button>
          )}
        </section>
      )}
    </DateActionsContext.Provider>
  );
}
