import { useEffect, useRef, useState, type FormEvent } from 'react';
import { getJson, type Chain } from './api.ts';
import styles from './app.module.css';
import { ChainPulse } from './chain-pulse.tsx';
import { AddressPage } from './pages/address.tsx';
import { BlockPage } from './pages/block.tsx';
import { ContractsPage } from './pages/contracts.tsx';
import { DevPage } from './pages/dev.tsx';
import { EventsPage } from './pages/events.tsx';
import { HomePage } from './pages/home.tsx';
import { TokenPage } from './pages/token.tsx';
import { TransactionPage } from './pages/transaction.tsx';
import { LabelsContext, shortHash } from './format.tsx';
import { Link, navigate, usePath } from './router.tsx';
import { AnvilMark, SearchIcon } from './ui/icons.tsx';
import { useSameAddress } from './ui/same-address.ts';
import { ThemeMenu } from './ui/theme-menu.tsx';

const PAGE_OF = { block: '/block/', transaction: '/tx/', address: '/address/' } as const;

/** What the browser tab shows for a path. */
function titleOf(path: string): string {
  const [, section, id = ''] = path.split('/');
  const names: Record<string, string> = {
    block: `Block ${id}`,
    tx: `Transaction ${shortHash(id)}`,
    address: `Address ${shortHash(id)}`,
    token: `Token ${shortHash(id)}`,
    contracts: 'Contracts',
    events: 'Events',
    dev: 'Control panel'
  };
  const name = names[section ?? ''];
  return name ? `${name} · Hearth` : 'Hearth';
}

const typesText = (target: EventTarget | null) => target instanceof HTMLElement && target.matches('input, select, textarea');

function Search({ chain }: { chain: Chain }) {
  const [term, setTerm] = useState('');
  const [miss, setMiss] = useState('');
  const input = useRef<HTMLInputElement>(null);

  // `/` goes to the search from anywhere but another field.
  useEffect(() => {
    const focus = (event: KeyboardEvent) => {
      if (event.key !== '/' || event.ctrlKey || event.metaKey || event.altKey || typesText(event.target)) return;
      event.preventDefault();
      input.current?.focus();
    };
    document.addEventListener('keydown', focus);
    return () => document.removeEventListener('keydown', focus);
  }, []);

  const submit = (event: FormEvent) => {
    event.preventDefault();
    const query = term.trim();
    if (!query) return;
    getJson<{ kind: keyof typeof PAGE_OF; id: string }>(`/api/chains/${chain.id}/search?q=${encodeURIComponent(query)}`)
      .then(({ kind, id }) => {
        setTerm('');
        setMiss('');
        input.current?.blur();
        navigate(`${PAGE_OF[kind]}${id}`);
      })
      .catch(() => setMiss(`Nothing found for “${query}”`));
  };

  return (
    <form className={styles['search']} onSubmit={submit} role="search">
      <SearchIcon />
      <input
        ref={input}
        value={term}
        onChange={(event) => {
          setTerm(event.target.value);
          setMiss('');
        }}
        onKeyDown={(event) => {
          if (event.key !== 'Escape') return;
          setMiss('');
          event.currentTarget.blur();
        }}
        placeholder="Block, transaction or address"
        aria-label="Search for a block number, transaction hash or address"
        enterKeyHint="search"
        spellCheck={false}
        autoComplete="off"
      />
      <kbd aria-hidden="true">/</kbd>
      {miss && (
        <span className={styles['miss']} role="alert">
          {miss}
        </span>
      )}
    </form>
  );
}

function Page({ chain, path }: { chain: Chain; path: string }) {
  const [, section, id] = path.split('/');
  if (section === 'block' && id) return <BlockPage chain={chain} reference={id} />;
  if (section === 'tx' && id) return <TransactionPage chain={chain} hash={id} />;
  if (section === 'address' && id) return <AddressPage key={id} chain={chain} address={id} />;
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

  useSameAddress();
  useEffect(() => {
    document.title = titleOf(path);
  }, [path]);

  const pages = [
    { to: '/contracts', name: 'Contracts', shown: true },
    { to: '/events', name: 'Events', shown: chain?.capabilities.chainEvents },
    { to: '/dev', name: 'Control panel', shown: chain?.capabilities.devControls }
  ];

  return (
    <LabelsContext.Provider value={labels}>
      <a className={styles['skip']} href="#main">
        Skip to the content
      </a>
      <header className={styles['header']}>
        <div className={styles['bar']}>
          <Link to="/" className={styles['brand']}>
            <AnvilMark /> Hearth
          </Link>
          <nav className={styles['nav']} aria-label="Pages">
            {pages
              .filter((page) => page.shown)
              .map(({ to, name }) => (
                <Link key={to} to={to} aria-current={path === to ? 'page' : undefined}>
                  {name}
                </Link>
              ))}
          </nav>
          {chain && <Search chain={chain} />}
          {chain && <ChainPulse key={chain.id} chain={chain} />}
          <ThemeMenu />
        </div>
      </header>
      <main id="main" className={styles['main']}>
        {problem && <p className="error">{problem}</p>}
        {chain && <Page key={path} chain={chain} path={path} />}
      </main>
    </LabelsContext.Provider>
  );
}
