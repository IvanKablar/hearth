// @vitest-environment happy-dom
import { act, type ReactNode } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Chain } from '../api.ts';
import { LabelsContext } from '../format.tsx';
import { ContractsPage } from './contracts.tsx';
import { DevPage } from './dev.tsx';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const CHAIN: Chain = {
  id: 'anvil-local',
  name: 'Anvil anvil-local',
  capabilities: { devControls: true, traces: true, blockTraces: true, chainEvents: true, opcodeTraces: true, finality: [], reorgs: false, resets: true },
  readOnly: true,
  firstBlock: '709'
};
const TOKEN = `0x${'c'.repeat(40)}`;
const SEEN = [`0x${'d'.repeat(40)}`, `0x${'e'.repeat(40)}`];

/** Answers by path: a body as JSON, or a response as it is. */
let answers: Record<string, unknown> = {};
let root: Root | null = null;
let host: HTMLElement;

async function render(node: ReactNode) {
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
  await act(async () => root!.render(<LabelsContext.Provider value={{ [TOKEN]: 'Token' }}>{node}</LabelsContext.Provider>));
  await settle();
}

/** Lets the answers arrive and React show them. */
async function settle() {
  for (let i = 0; i < 3; i++) await act(async () => new Promise((resolve) => setTimeout(resolve, 0)));
}

beforeEach(() => {
  answers = {};
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: string) => {
      const answer = answers[input];
      if (answer instanceof Response) return answer;
      if (answer === undefined) return new Response(JSON.stringify({ error: `no answer for ${input}` }), { status: 404, headers: { 'content-type': 'application/json' } });
      return new Response(JSON.stringify(answer), { status: 200, headers: { 'content-type': 'application/json' } });
    })
  );
});

afterEach(async () => {
  await act(async () => root?.unmount());
  root = null;
  host.remove();
  window.localStorage.clear();
  vi.unstubAllGlobals();
});

describe('contracts page', () => {
  it('lists the verified contracts with version and creation, and the others page by page', async () => {
    answers['/api/chains/anvil-local/contracts'] = [
      { address: TOKEN, match: 'full', name: 'HearthTestToken', sourcePath: 'src/T.sol', compiler: '0.8.24', version: '79cf5219d96e', creation: null }
    ];
    answers['/api/chains/anvil-local/contracts/unverified'] = {
      contracts: [{ address: SEEN[0], seenAs: 'created', lastBlock: '765', creation: { blockNumber: '764', transactionHash: `0x${'1'.repeat(64)}`, timestamp: 1798040746 } }],
      next: `765-${SEEN[0]}`
    };
    answers[`/api/chains/anvil-local/contracts/unverified?before=765-${SEEN[0]}`] = {
      contracts: [{ address: SEEN[1], seenAs: 'events', lastBlock: '740', creation: null }],
      next: null
    };
    await render(<ContractsPage chain={CHAIN} />);

    const text = host.textContent;
    expect(text).toContain('HearthTestToken');
    expect(text).toContain('79cf5219d96e');
    expect(text).toContain('before block 709');
    expect(text).toContain('Not verified');
    expect(host.querySelector(`[data-address="${SEEN[0]}"]`)).not.toBeNull();
    expect(host.querySelector(`[data-address="${SEEN[1]}"]`)).toBeNull();

    const more = [...host.querySelectorAll('button')].find((button) => button.textContent === 'Load more')!;
    await act(async () => more.click());
    await settle();
    expect(host.querySelector(`[data-address="${SEEN[1]}"]`)).not.toBeNull();
    expect(host.textContent).toContain('Emitted events');
    expect([...host.querySelectorAll('button')].some((button) => button.textContent === 'Load more')).toBe(false);
  });

  it('shows an error the server sent as text, by status and text', async () => {
    answers['/api/chains/anvil-local/contracts'] = new Response('Hearth does not answer to evil.example', { status: 403, headers: { 'content-type': 'text/plain' } });
    answers['/api/chains/anvil-local/contracts/unverified'] = { contracts: [], next: null };
    await render(<ContractsPage chain={CHAIN} />);

    expect(host.querySelector('.error')?.textContent).toContain('403: Hearth does not answer to evil.example');
  });
});

describe('control panel', () => {
  const state = (enabled: boolean) => ({
    enabled, snapshots: true, maxWaypoints: 10, latest: { number: '5', hash: `0x${'2'.repeat(64)}`, timestamp: 1700000000 }, waypoints: []
  });

  it('says it is read-only and asks for no token', async () => {
    answers['/api/chains/anvil-local/dev'] = state(false);
    await render(<DevPage chain={CHAIN} />);

    expect(host.textContent).toContain('Read-only');
    expect(host.querySelector('input[type="password"]')).toBeNull();
  });

  it('takes a token from the address and keeps it in this browser, without leaving it in the address bar', async () => {
    answers['/api/chains/anvil-local/dev'] = state(true);
    window.history.replaceState(null, '', '/dev#token=s3cret');
    await render(<DevPage chain={{ ...CHAIN, readOnly: false }} />);

    expect(window.localStorage.length).toBe(1);
    expect(Object.values({ ...window.localStorage })).toContain('s3cret');
    expect(window.location.hash).toBe('');
    expect(host.textContent).toContain('Token saved in this browser.');
    expect(host.querySelector('input[type="password"]')).not.toBeNull();
  });
});
