import { useContext, useEffect, useState } from 'react';
import { getJson, type Chain, type ChainEventPage } from '../api.ts';
import { AddressLink, BlockLink, EventDetails, LabelsContext, shortHash, time, TxLink } from '../format.tsx';
import { keyOf, withNewest } from '../live-events.ts';
import { listen } from '../live-stream.ts';
import { navigate, useQuery } from '../router.tsx';
import { Loading } from '../ui/loading.tsx';
import styles from './events.module.css';

const PAGE = 50;

const messageOf = (error: unknown) => (error instanceof Error ? error.message : String(error));

/** The address of this page with a filter; empty parts are left out. */
function filtered(contract: string, event: string): string {
  const query = new URLSearchParams({ ...(contract && { contract }), ...(event && { event }) }).toString();
  return query ? `/events?${query}` : '/events';
}

/** The events of all contracts, newest first and updated live. The filter is part of the address, so it can be shared. */
export function EventsPage({ chain }: { chain: Chain }) {
  const labels = useContext(LabelsContext);
  const query = useQuery();
  const contract = query.get('contract')?.toLowerCase() ?? '';
  const event = query.get('event') ?? '';
  const path = `/api/chains/${chain.id}/events?${new URLSearchParams({ limit: String(PAGE), ...(contract && { address: contract }), ...(event && { event }) })}`;
  const [shown, setShown] = useState<{ path: string; page: ChainEventPage } | null>(null);
  const [notice, setNotice] = useState('');

  useEffect(() => {
    let closed = false;
    let loading = false;
    let again = false;
    // One request at a time; what arrives meanwhile is fetched by one more at the end.
    const load = async () => {
      if (loading) {
        again = true;
        return;
      }
      loading = true;
      do {
        again = false;
        try {
          const page = await getJson<ChainEventPage>(path);
          if (closed) return;
          setShown((current) => ({ path, page: withNewest(current?.path === path ? current.page : null, page) }));
          setNotice('');
        } catch (error) {
          if (!closed) setNotice(messageOf(error));
        }
      } while (again && !closed);
      loading = false;
    };
    void load();

    const reload = () => void load();
    const stop = listen(chain.id, {
      // Also after a lost connection, for what happened meanwhile.
      open: reload,
      blocks: (data) => {
        const { blocks } = JSON.parse(data) as { blocks: { transactionCount: number }[] };
        if (blocks.some((block) => block.transactionCount > 0)) void load();
      },
      verified: reload,
      reset: reload
    });
    return () => {
      closed = true;
      stop();
    };
  }, [chain.id, path]);

  const page = shown?.page;
  const older = () => {
    if (!page?.next) return;
    const { next } = page;
    getJson<ChainEventPage>(`${path}&before=${next}`)
      .then((loaded) =>
        setShown((current) =>
          current?.path === path && current.page.next === next
            ? { path, page: { ...current.page, logs: [...current.page.logs, ...loaded.logs], next: loaded.next } }
            : current
        )
      )
      .catch((error: unknown) => setNotice(messageOf(error)));
  };

  const names = new Map(page?.emitters.map((emitter) => [emitter.address, emitter.contract]));
  const addresses = [...new Set([...names.keys(), ...(contract ? [contract] : [])])];
  const nameOf = (address: string) => [labels[address] ?? names.get(address), shortHash(address)].filter(Boolean).join(' · ');
  const events = page?.emitters.filter((emitter) => !contract || emitter.address === contract).flatMap((emitter) => emitter.events) ?? [];

  return (
    <>
      <div className="title">
        <h1>Events</h1> <span className="live">live</span>
      </div>
      <div className={styles['filter']}>
        <label>
          Contract{' '}
          <select value={contract} onChange={(e) => navigate(filtered(e.target.value, event))}>
            <option value="">all</option>
            {addresses
              .map((address) => ({ address, name: nameOf(address) }))
              .sort((a, b) => a.name.localeCompare(b.name))
              .map(({ address, name }) => (
                <option key={address} value={address}>
                  {name}
                </option>
              ))}
          </select>
        </label>
        <label>
          Event{' '}
          <select value={event} onChange={(e) => navigate(filtered(contract, e.target.value))}>
            <option value="">all</option>
            {[...new Set([...events, ...(event ? [event] : [])])].sort().map((name) => (
              <option key={name}>{name}</option>
            ))}
          </select>
        </label>
        {(contract || event) && (
          <button type="button" className="link" onClick={() => navigate('/events')}>
            Show all
          </button>
        )}
      </div>
      {notice && (
        <p role="status" className="notice">
          {notice}
        </p>
      )}
      {!page && !notice && <Loading what="events" />}
      {page?.logs.length === 0 && <p className="muted">{contract || event ? 'No such event yet.' : 'No events yet.'} New ones appear here by themselves.</p>}
      {page && page.logs.length > 0 && (
        <div className="scroll">
          <table>
            <thead>
              <tr>
                <th>Time</th>
                <th>Contract</th>
                <th>Event</th>
                <th>Transaction</th>
                <th>Block</th>
              </tr>
            </thead>
            <tbody>
              {page.logs.map((log) => (
                <tr key={keyOf(log)}>
                  <td className="num">{time(log.timestamp)}</td>
                  <td>
                    {!labels[log.address] && <span className={styles['contract']}>{names.get(log.address)}</span>} <AddressLink address={log.address} />{' '}
                    {labels[log.address] && <span className="muted">{names.get(log.address)}</span>}
                  </td>
                  <td className="wrap">
                    <EventDetails log={log} />
                  </td>
                  <td>
                    <TxLink hash={log.transactionHash} />
                  </td>
                  <td>
                    <BlockLink number={log.blockNumber} />
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {page?.next && (
        <button type="button" className="quiet" onClick={older}>
          Load older events
        </button>
      )}
    </>
  );
}
