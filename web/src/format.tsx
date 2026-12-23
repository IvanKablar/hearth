import { createContext, useContext } from 'react';
import { formatEther, formatGwei, formatUnits } from 'viem';
import type { Decoded, Log, SourceLine, TokenInfo, TokenTransfer, Transaction } from './api.ts';
import { DateValue } from './date-value.tsx';
import { namesDate, secondsOf } from './dates.ts';
import { Link } from './router.tsx';
import { AddressMark } from './ui/address-mark.tsx';
import { CheckIcon, CrossIcon, HalfShieldIcon, ShieldIcon } from './ui/icons.tsx';

export const shortHash = (hash: string) => `${hash.slice(0, 10)}…${hash.slice(-6)}`;

export { time } from './time.ts';

/** A `datetime-local` value as unix seconds; null when empty. */
export const unixOf = (value: string) => (value ? Math.floor(new Date(value).getTime() / 1000) : null);

export const ether = (wei: string) => `${formatEther(BigInt(wei))} ETH`;

/** An amount in a table: nothing sent steps back, so that amounts stand out. */
export function Ether({ wei }: { wei: string }) {
  return <span className={wei === '0' ? 'num muted' : 'num'}>{ether(wei)}</span>;
}

export const gwei = (wei: string) => `${formatGwei(BigInt(wei))} gwei`;

export const fee = (tx: Transaction) => ether((BigInt(tx.gasUsed) * BigInt(tx.gasPrice)).toString());

/** What a transaction does: deploy a contract, transfer plainly, or call a function (by name when known). */
export const method = (tx: Transaction) =>
  !tx.to ? 'deploy' : tx.input.length < 10 ? 'transfer' : (tx.methodName ?? tx.input.slice(0, 10));

/** A token amount in its own units when the decimals are known, e.g. `12.5 HTT`; NFTs by id. */
export function tokenAmount(transfer: Pick<TokenTransfer, 'standard' | 'value' | 'tokenId'>, info?: TokenInfo | null): string {
  const symbol = info?.symbol ?? '';
  if (transfer.standard === 'ERC-721') return `#${transfer.tokenId} ${symbol}`.trim();
  const amount = info?.decimals != null ? formatUnits(BigInt(transfer.value), info.decimals) : transfer.value;
  const id = transfer.standard === 'ERC-1155' ? ` of #${transfer.tokenId}` : '';
  return `${amount} ${symbol}${id}`.replace(/\s+/g, ' ').trim();
}

export const ADDRESS = /^0x[0-9a-f]{40}$/;

/** Stands for nobody: tokens are minted from it and burnt to it, and unset addresses hold it. */
export const ZERO_ADDRESS = `0x${'0'.repeat(40)}`;

/** Longer lists stay JSON, which scrolls. */
const MAX_LISTED = 50;

const isStruct = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);

/** Members of a struct come without their type; whole numbers are enough for the name and the range to tell a date. */
const typeOfMember = (value: unknown) => (Array.isArray(value) ? 'uint256[]' : typeof value === 'string' && /^\d+$/.test(value) ? 'uint256' : '');

/** A decoded argument: addresses as links, dates (told by name and type) with their date, structs by member, lists as JSON. */
export function Value({ value, name = '', type = '' }: { value: unknown; name?: string; type?: string }) {
  if (namesDate(name, type)) {
    if (typeof value === 'string') return <DateValue value={value} />;
    if (Array.isArray(value) && value.length > 0 && value.length <= MAX_LISTED && value.every((item) => secondsOf(item) !== null)) {
      return (
        <ol className="dates" start={0}>
          {value.map((item, i) => (
            <li key={i}>
              <DateValue value={String(item)} />
            </li>
          ))}
        </ol>
      );
    }
  }
  if (typeof value === 'string' && ADDRESS.test(value)) return <AddressLink address={value} />;
  if (typeof value === 'string' || typeof value === 'number') return <span className="mono">{value}</span>;
  if (typeof value === 'boolean') return <span className="mono">{String(value)}</span>;
  if (isStruct(value)) {
    return (
      <table className="args">
        <tbody>
          {Object.entries(value).map(([member, inner]) => (
            <tr key={member}>
              <td className="mono">{member}</td>
              <td>
                <Value value={inner} name={member} type={typeOfMember(inner)} />
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    );
  }
  if (Array.isArray(value) && value.length > 0 && value.length <= MAX_LISTED && value.every(isStruct)) {
    return (
      <ol className="structs" start={0}>
        {value.map((item, i) => (
          <li key={i}>
            <Value value={item} />
          </li>
        ))}
      </ol>
    );
  }
  return <pre className="data">{JSON.stringify(value, null, 2)}</pre>;
}

/** The arguments of a decoded call, event or error. */
export function Arguments({ decoded }: { decoded: Decoded }) {
  if (decoded.args.length === 0) return <span className="muted">no arguments</span>;
  // An output without a name gets one from the server (out0, out1, …), which says nothing while there is only one.
  const only = decoded.args.length === 1 && /^out\d+$/.test(decoded.args[0]!.name);
  return (
    <table className="args">
      <tbody>
        {decoded.args.map((arg, i) => (
          <tr key={i}>
            {!only && <td className="mono">{arg.name}</td>}
            <td className="mono muted">{arg.type}</td>
            <td>
              {/* An output without a name is what the function is called after. */}
              <Value value={arg.value} name={/^out\d+$/.test(arg.name) ? decoded.name : arg.name} type={arg.type} />
            </td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

/** An event by its signature, with its arguments to unfold; by its first topic when no ABI explains it. */
export function EventDetails({ log }: { log: Log }) {
  if (!log.decoded) return <span className="mono muted">{log.topics[0] ? `${log.topics[0].slice(0, 10)}…` : 'anonymous'}</span>;
  return (
    <details>
      <summary className="mono">{log.decoded.signature}</summary>
      <Arguments decoded={log.decoded} />
    </details>
  );
}

export function TokenLink({ token, info }: { token: string; info?: TokenInfo | null }) {
  return (
    <Link to={`/token/${token}`} className={info?.symbol ? undefined : 'mono'}>
      {info?.symbol ?? shortHash(token)}
    </Link>
  );
}

/** A contract's verification as a badge. */
export function Verified({ match }: { match: 'full' | 'partial' }) {
  const full = match === 'full';
  return (
    <span className={full ? 'pill ok' : 'pill half'} title={full ? 'Same code and metadata as the artifact' : 'Same code; the metadata hash differs'}>
      {full ? <ShieldIcon size={14} /> : <HalfShieldIcon size={14} />} Verified · {match} match
    </span>
  );
}

/** Names for addresses of the current chain (address → name), from the server's label files. */
export const LabelsContext = createContext<Readonly<Record<string, string>>>({});

/** An address with its mark, by its name when one is known (the full address in the tooltip), otherwise shortened. */
/** A place in a verified contract's sources, opened on the contract's page; without an address on the page shown. */
export function SourceLink({ at, address }: { at: SourceLine; address?: string }) {
  const query = `?source=${encodeURIComponent(at.path)}&line=${at.line}`;
  return (
    <Link to={address ? `/address/${address}${query}` : query} className="mono" title={`${at.path}, line ${at.line}`}>
      {at.path.split('/').at(-1)}:{at.line}
    </Link>
  );
}

export function AddressLink({ address, current }: { address: string; current?: string }) {
  const name = useContext(LabelsContext)[address];
  if (address === ZERO_ADDRESS && !name) return <span className="muted" title={address}>zero address</span>;
  const content = (
    <>
      <AddressMark address={address} /> {name ? <span className="label">{name}</span> : <span className="mono">{shortHash(address)}</span>}
    </>
  );
  if (address === current) return <span title={address} data-address={address}>{content}</span>;
  return (
    <Link to={`/address/${address}`} title={address} data-address={address}>
      {content}
    </Link>
  );
}

export function TxLink({ hash, full }: { hash: string; full?: boolean }) {
  return (
    <Link to={`/tx/${hash}`} className="mono">
      {full ? hash : shortHash(hash)}
    </Link>
  );
}

export function BlockLink({ number }: { number: string }) {
  return (
    <Link to={`/block/${number}`} className="num">
      {number}
    </Link>
  );
}

export function Status({ status }: { status: Transaction['status'] }) {
  if (status === 'success') {
    return (
      <span className="pill calm">
        <CheckIcon size={14} /> Success
      </span>
    );
  }
  return (
    <span className="pill bad">
      <CrossIcon size={12} /> Reverted
    </span>
  );
}

/** Where a transaction goes: its receiver, or the contract it created. */
export function Target({ tx, current }: { tx: Transaction; current?: string }) {
  if (tx.to) return <AddressLink address={tx.to} current={current} />;
  if (tx.createdContract) {
    return (
      <span>
        <span className="tag">create</span> <AddressLink address={tx.createdContract} current={current} />
      </span>
    );
  }
  return (
    <span>
      <span className="tag">create</span> <span className="muted">failed, no contract</span>
    </span>
  );
}
