import { useEffect, useState } from 'react';
import { getJson, useJson, type Chain, type CreatedAt, type ListedContract, type UnverifiedContract, type UnverifiedPage } from '../api.ts';
import { AddressLink, BlockLink, Verified } from '../format.tsx';
import { Link } from '../router.tsx';
import { time } from '../time.ts';
import { Loading } from '../ui/loading.tsx';

const messageOf = (error: unknown) => (error instanceof Error ? error.message : String(error));

/** How Hearth came to know a contract it did not verify. */
const SEEN_AS: Record<UnverifiedContract['seenAs'], string> = {
  named: 'Named',
  created: 'Created',
  events: 'Emitted events'
};

/** When the contract was created; before the first block Hearth read, only that is known. */
function Created({ creation, firstBlock }: { creation: CreatedAt | null; firstBlock: string | null }) {
  if (!creation) return <span className="muted">{firstBlock === null ? '–' : `before block ${firstBlock}`}</span>;
  return (
    <>
      <Link to={`/tx/${creation.transactionHash}`}>{creation.timestamp === null ? 'Transaction' : time(creation.timestamp)}</Link>
      <span className="muted"> · block </span>
      <BlockLink number={creation.blockNumber} />
    </>
  );
}

/** The verified contracts of the chain, and below those Hearth saw but did not verify. */
export function ContractsPage({ chain }: { chain: Chain }) {
  const loaded = useJson<ListedContract[]>(`/api/chains/${chain.id}/contracts`);
  if (loaded.state === 'loading') return <Loading what="contracts" />;
  if (loaded.state === 'error') return <p className="error">{loaded.message}</p>;

  return (
    <>
      <div className="title">
        <h1>Verified contracts</h1>
      </div>
      <p className="muted narrow">
        Verified against Foundry or Hardhat artifacts: from the directories in <span className="mono">HEARTH_ARTIFACTS</span>{' '}
        or uploaded on a contract's page.
      </p>
      {loaded.data.length === 0 ? (
        <section>
          <p>No contract is verified yet.</p>
        </section>
      ) : (
        <section>
          <div className="scroll">
            <table>
              <thead>
                <tr>
                  <th>Contract</th>
                  <th>Address</th>
                  <th>Source</th>
                  <th>Compiler</th>
                  <th title="A hash of the compiled code: two builds with the same name differ in it">Version</th>
                  <th>Created</th>
                  <th>Verification</th>
                </tr>
              </thead>
              <tbody>
                {loaded.data.map((contract) => (
                  <tr key={contract.address}>
                    <td>
                      <Link to={`/address/${contract.address}`} className="label">
                        {contract.name}
                      </Link>
                    </td>
                    <td>
                      <AddressLink address={contract.address} />
                    </td>
                    <td className="mono muted">{contract.sourcePath}</td>
                    <td className="mono muted">{contract.compiler ?? '–'}</td>
                    <td className="mono muted">{contract.version}</td>
                    <td>
                      <Created creation={contract.creation} firstBlock={chain.firstBlock} />
                    </td>
                    <td>
                      <Verified match={contract.match} />
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      )}
      <Unverified chain={chain} />
    </>
  );
}

/** Contracts Hearth saw but did not verify, most recently active first and page by page. */
function Unverified({ chain }: { chain: Chain }) {
  const path = `/api/chains/${chain.id}/contracts/unverified`;
  const [page, setPage] = useState<UnverifiedPage | null>(null);
  const [notice, setNotice] = useState('');

  useEffect(() => {
    let current = true;
    setPage(null);
    getJson<UnverifiedPage>(path)
      .then((loaded) => current && setPage(loaded))
      .catch((error: unknown) => current && setNotice(messageOf(error)));
    return () => {
      current = false;
    };
  }, [path]);

  const more = () => {
    if (!page?.next) return;
    const { next } = page;
    getJson<UnverifiedPage>(`${path}?before=${next}`)
      .then((loaded) =>
        setPage((shown) => (shown?.next === next ? { contracts: [...shown.contracts, ...loaded.contracts], next: loaded.next } : shown))
      )
      .catch((error: unknown) => setNotice(messageOf(error)));
  };

  if (!page) return notice ? <p className="error">{notice}</p> : null;
  return (
    <section>
      <h2 id="unverified">Not verified</h2>
      <p className="muted narrow">
        Contracts Hearth saw {chain.capabilities.chainEvents ? 'created or emitting events' : 'created'} in the blocks it read, and named
        ones. Opening one tries it against the artifacts. Those that stay here match none: perhaps an older build, which can be added as
        another directory in <span className="mono">HEARTH_ARTIFACTS</span>.
      </p>
      {page.contracts.length === 0 ? (
        <p>Every contract Hearth saw is verified.</p>
      ) : (
        <div className="scroll">
          <table>
            <thead>
              <tr>
                <th>Address</th>
                <th>Seen</th>
                <th>Last active</th>
                <th>Created</th>
              </tr>
            </thead>
            <tbody>
              {page.contracts.map((contract) => (
                <tr key={contract.address}>
                  <td>
                    <AddressLink address={contract.address} />
                  </td>
                  <td className="muted">{SEEN_AS[contract.seenAs]}</td>
                  <td>{contract.lastBlock === null ? <span className="muted">–</span> : <BlockLink number={contract.lastBlock} />}</td>
                  <td>
                    <Created creation={contract.creation} firstBlock={chain.firstBlock} />
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {notice && <p className="error">{notice}</p>}
      {page.next && (
        <button type="button" className="quiet" onClick={more}>
          Load more
        </button>
      )}
    </section>
  );
}
