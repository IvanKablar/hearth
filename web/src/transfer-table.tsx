import type { TokenInfo, TokenTransfer } from './api.ts';
import { AddressLink, BlockLink, TokenLink, tokenAmount, TxLink } from './format.tsx';

const ZERO = `0x${'0'.repeat(40)}`;

/** Token transfers as a table. `current` marks an address on its own page; `hideToken` on a token's page. */
export function TransferTable({
  transfers,
  tokens,
  current,
  hideToken
}: {
  transfers: TokenTransfer[];
  tokens?: Record<string, TokenInfo>;
  current?: string;
  hideToken?: boolean;
}) {
  if (transfers.length === 0) return <p className="muted">No token transfers.</p>;
  return (
    <div className="scroll">
      <table>
        <thead>
          <tr>
            <th>Transaction</th>
            <th>Block</th>
            {!hideToken && <th>Token</th>}
            <th>From</th>
            <th>To</th>
            <th className="right">Amount</th>
          </tr>
        </thead>
        <tbody>
          {transfers.map((t) => (
            <tr key={`${t.blockNumber}-${t.logIndex}-${t.batchIndex}`}>
              <td>
                <TxLink hash={t.transactionHash} />
              </td>
              <td>
                <BlockLink number={t.blockNumber} />
              </td>
              {!hideToken && (
                <td>
                  <TokenLink token={t.token} info={tokens?.[t.token]} /> <span className="tag">{t.standard}</span>
                </td>
              )}
              <td>{t.from === ZERO ? <span className="tag">mint</span> : <AddressLink address={t.from} current={current} />}</td>
              <td>{t.to === ZERO ? <span className="tag">burn</span> : <AddressLink address={t.to} current={current} />}</td>
              <td className="right num">{tokenAmount(t, tokens?.[t.token])}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
