import { useJson, type Chain, type Contract } from '../api.ts';
import { AddressLink, Verified } from '../format.tsx';
import { Link } from '../router.tsx';
import { Loading } from '../ui/loading.tsx';

/** All verified contracts of the chain. */
export function ContractsPage({ chain }: { chain: Chain }) {
  const loaded = useJson<Contract[]>(`/api/chains/${chain.id}/contracts`);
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
    </>
  );
}
