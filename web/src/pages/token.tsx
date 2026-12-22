import { useEffect, useState } from 'react';
import { getJson, useJson, type Chain, type TokenDetails, type TransferPage } from '../api.ts';
import { AddressLink, tokenAmount, Verified } from '../format.tsx';
import { TransferTable } from '../transfer-table.tsx';
import { Copy } from '../ui/copy.tsx';
import { Loading } from '../ui/loading.tsx';

const PAGE = 25;

export function TokenPage({ chain, address }: { chain: Chain; address: string }) {
  const loaded = useJson<TokenDetails>(`/api/chains/${chain.id}/tokens/${address}`);
  const [transfers, setTransfers] = useState<TransferPage | null>(null);
  const base = `/api/chains/${chain.id}/tokens/${address}/transfers?limit=${PAGE}`;

  useEffect(() => {
    getJson<TransferPage>(base)
      .then(setTransfers)
      .catch(() => setTransfers(null));
  }, [base]);

  const older = () => {
    if (!transfers?.next) return;
    getJson<TransferPage>(`${base}&before=${transfers.next}`)
      .then((page) => setTransfers({ transfers: [...transfers.transfers, ...page.transfers], next: page.next }))
      .catch(() => {});
  };

  if (loaded.state === 'loading') return <Loading what="token" />;
  if (loaded.state === 'error') return <p className="error">{loaded.message}</p>;
  const token = loaded.data;
  const info = token.info;
  const fungible = token.standard !== 'ERC-721';

  return (
    <>
      <div className="title">
        <h1>
          {info?.name ?? 'Token'} {info?.symbol && <span className="muted">{info.symbol}</span>}
        </h1>
        <span className="tag">{token.standard}</span>
      </div>
      <dl className="facts">
        <dt>Contract</dt>
        <dd>
          <AddressLink address={token.address} /> <Copy text={token.address} what="token address" />
          {token.contract && (
            <>
              {' '}
              <span className="muted">{token.contract.name}</span> <Verified match={token.contract.match} />
            </>
          )}
        </dd>
        {info?.decimals != null && (
          <>
            <dt>Decimals</dt>
            <dd className="num">{info.decimals}</dd>
          </>
        )}
        <dt>Holders</dt>
        <dd className="num">
          {token.holderCount} <span className="muted">computed from all transfers since genesis</span>
        </dd>
      </dl>

      <section>
        <h2>
          Holders {token.holderCount > token.holders.length && <span className="muted">largest {token.holders.length} of {token.holderCount}</span>}
        </h2>
        {token.holders.length === 0 ? (
          <p className="muted">Nobody holds this token.</p>
        ) : (
          <div className="scroll">
            <table>
              <thead>
                <tr>
                  <th className="right tight">#</th>
                  <th>Holder</th>
                  {token.standard === 'ERC-1155' && <th>Token id</th>}
                  <th className="right">{fungible ? 'Balance' : 'Tokens held'}</th>
                </tr>
              </thead>
              <tbody>
                {token.holders.map((holder, i) => (
                  <tr key={`${holder.holder}-${holder.tokenId ?? ''}`}>
                    <td className="right num muted">{i + 1}</td>
                    <td>
                      <AddressLink address={holder.holder} />
                    </td>
                    {token.standard === 'ERC-1155' && <td className="num">#{holder.tokenId}</td>}
                    <td className="right num">
                      {fungible
                        ? tokenAmount({ standard: token.standard, value: holder.balance, tokenId: null }, info)
                        : holder.balance}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>

      <section>
        <h2>Transfers</h2>
        {transfers && (
          <TransferTable transfers={transfers.transfers} tokens={info ? { [token.address]: info } : undefined} hideToken />
        )}
        {transfers?.next && (
          <button type="button" className="quiet" onClick={older}>
            Load older transfers
          </button>
        )}
      </section>
    </>
  );
}
