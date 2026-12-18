import { useJson, type Chain, type Contract } from '../api.ts';
import { AddressLink, Verified } from '../format.tsx';

/** All verified contracts of the chain. */
export function ContractsPage({ chain }: { chain: Chain }) {
  const loaded = useJson<Contract[]>(`/api/chains/${chain.id}/contracts`);
  if (loaded.state === 'loading') return <p className="muted">Loading contracts…</p>;
  if (loaded.state === 'error') return <p className="error">{loaded.message}</p>;

  return (
    <>
      <h2>Verified contracts</h2>
      <p className="muted">
        Verified against Foundry or Hardhat artifacts: from the directories in <span className="mono">HEARTH_ARTIFACTS</span>{' '}
        or uploaded on a contract's page.
      </p>
      {loaded.data.length === 0 ? (
        <p className="muted">No contract is verified yet.</p>
      ) : (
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
                  <td>{contract.name}</td>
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
      )}
    </>
  );
}
