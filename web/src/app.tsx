import { useEffect, useState, type FormEvent } from 'react';
import { getJson, type Chain } from './api.ts';
import { AddressPage } from './pages/address.tsx';
import { BlockPage } from './pages/block.tsx';
import { ContractsPage } from './pages/contracts.tsx';
import { DevPage } from './pages/dev.tsx';
import { EventsPage } from './pages/events.tsx';
import { HomePage } from './pages/home.tsx';
import { TokenPage } from './pages/token.tsx';
import { TransactionPage } from './pages/transaction.tsx';
import { LabelsContext } from './format.tsx';
import { Link, navigate, usePath } from './router.tsx';

const PAGE_OF = { block: '/block/', transaction: '/tx/', address: '/address/' } as const;

function Search({ chain }: { chain: Chain }) {
  const [term, setTerm] = useState('');
  const [miss, setMiss] = useState('');

  const submit = (event: FormEvent) => {
    event.preventDefault();
    const query = term.trim();
    if (!query) return;
    getJson<{ kind: keyof typeof PAGE_OF; id: string }>(`/api/chains/${chain.id}/search?q=${encodeURIComponent(query)}`)
      .then(({ kind, id }) => {
        setTerm('');
        setMiss('');
        navigate(`${PAGE_OF[kind]}${id}`);
      })
      .catch(() => setMiss(`Nothing found for “${query}”`));
  };

  return (
    <form className="search" onSubmit={submit} role="search">
      <input
        value={term}
        onChange={(event) => setTerm(event.target.value)}
        placeholder="Block number, transaction hash or address"
        aria-label="Search"
        spellCheck={false}
      />
      <button type="submit">Search</button>
      {miss && <span className="error">{miss}</span>}
    </form>
  );
}

function Page({ chain, path }: { chain: Chain; path: string }) {
  const [, section, id] = path.split('/');
  if (section === 'block' && id) return <BlockPage chain={chain} reference={id} />;
  if (section === 'tx' && id) return <TransactionPage chain={chain} hash={id} />;
  if (section === 'address' && id) return <AddressPage chain={chain} address={id} />;
  if (section === 'token' && id) return <TokenPage chain={chain} address={id} />;
  if (section === 'contracts') return <ContractsPage chain={chain} />;
  if (section === 'events' && chain.capabilities.chainEvents) return <EventsPage chain={chain} />;
  if (section === 'dev') return <DevPage chain={chain} />;
  if (!section) return <HomePage chain={chain} />;
  return <p className="error">This page does not exist.</p>;
}

/** Shell of the explorer: header with search, then the page of the current path. */
export function App() {
  const path = usePath();
  const [chain, setChain] = useState<Chain | null>(null);
  const [problem, setProblem] = useState('');
  const [labels, setLabels] = useState<Readonly<Record<string, string>>>({});

  useEffect(() => {
    getJson<Chain[]>('/api/chains')
      .then((chains) => (chains[0] ? setChain(chains[0]) : setProblem('No chain configured')))
      .catch(() => setProblem('API unreachable'));
  }, []);

  // Names change with a new deployment; asking again on every page is cheap.
  useEffect(() => {
    if (!chain) return;
    getJson<Record<string, string>>(`/api/chains/${chain.id}/labels`)
      .then(setLabels)
      .catch(() => setLabels({}));
  }, [chain, path]);

  return (
    <LabelsContext.Provider value={labels}>
      <header className="top">
        <div className="bar">
          <Link to="/" className="brand">
            Hearth
          </Link>
          {chain && <span className="chain">{chain.name}</span>}
          <nav className="nav">
            <Link to="/contracts">Contracts</Link>
            {chain?.capabilities.chainEvents && <Link to="/events">Events</Link>}
            {chain?.capabilities.devControls && <Link to="/dev">Control panel</Link>}
          </nav>
          {chain && <Search chain={chain} />}
        </div>
      </header>
      <main>
        {problem && <p className="error">{problem}</p>}
        {chain && <Page key={path} chain={chain} path={path} />}
      </main>
    </LabelsContext.Provider>
  );
}
