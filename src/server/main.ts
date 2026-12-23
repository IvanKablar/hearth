import { existsSync } from 'node:fs';
import { createServer } from 'node:https';
import { serve } from '@hono/node-server';
import { serveStatic } from '@hono/node-server/serve-static';
import { AnvilAdapter } from '../families/evm/adapters/anvil/anvil-adapter.ts';
import { CALL_GAS } from '../families/evm/evm-adapter.ts';
import { ArtifactDirectories, EvmVerifier } from '../families/evm/verifier.ts';
import { Indexer } from '../indexer/indexer.ts';
import { PostgresStorage } from '../storage/postgres/postgres-storage.ts';
import { accessFrom, PASSWORD_FILE } from './access.ts';
import { createApp, TRACE_GAS } from './app.ts';
import { DEV_TOKEN_FILE, devTokenFrom } from './dev-token.ts';
import { LabelFiles } from './labels.ts';
import { LiveHub } from './live.ts';

/** A whole number from the environment, or the fallback when it is not set; anything else stops the start. */
function wholeNumberIn(name: string, fallback: bigint, negative = false): bigint {
  const value = process.env[name]?.trim();
  if (!value) return fallback;
  if (!(negative ? /^-?\d+$/ : /^\d+$/).test(value)) throw new Error(`${name} must be a whole number${negative ? '' : ' of 0 or more'}, not ${value}`);
  return BigInt(value);
}

// Wiring of the modules. Configuration comes from the environment.
const port = Number(process.env['HEARTH_PORT'] ?? 7777);
const { hosts, password, tls, unencrypted, hostnames } = await accessFrom(process.env, PASSWORD_FILE);
// No changes at all: no dev controls, no writing functions, no uploads, and no token.
const readOnly = /^(1|true|yes|on)$/i.test(process.env['HEARTH_READ_ONLY']?.trim() ?? '');
// A block number, or counted back from the head: -1000 for the last thousand blocks.
const firstBlock = wholeNumberIn('HEARTH_FIRST_BLOCK', 0n, true);
// Percent of the time catching up may keep the node busy.
const catchUpShare = Number(wholeNumberIn('HEARTH_CATCH_UP_SHARE', 100n));
const callGas = wholeNumberIn('HEARTH_CALL_GAS', CALL_GAS);
const traceGas = wholeNumberIn('HEARTH_TRACE_GAS', TRACE_GAS);
const anvilRpc = process.env['HEARTH_ANVIL_RPC'] ?? 'http://127.0.0.1:8545';
const databaseUrl = process.env['HEARTH_DATABASE_URL'] ?? 'postgres://hearth:hearth@127.0.0.1:55432/hearth';
// Comma-separated artifact directories of Foundry (`out`) or Hardhat (`artifacts`) projects.
const artifactDirectories = (process.env['HEARTH_ARTIFACTS'] ?? '').split(',').map((d) => d.trim()).filter(Boolean);
// Comma-separated files naming addresses: `KEY=0x…` lines (e.g. a deployment's env output) or JSON `{ "0x…": "Name" }`.
const labelPaths = (process.env['HEARTH_LABELS'] ?? '').split(',').map((p) => p.trim()).filter(Boolean);

const storage = new PostgresStorage(databaseUrl);
await storage.migrate();

const artifacts = new ArtifactDirectories(artifactDirectories, storage);
const logArtifacts = (read: { directory: string; artifacts: number }[]) => {
  for (const { directory, artifacts: count } of read) console.log(`Artifacts: ${count} contracts from ${directory}`);
};
const firstRead = await artifacts.refresh();
logArtifacts(firstRead);
for (const directory of artifactDirectories) {
  if (!firstRead.some((read) => read.directory === directory)) console.warn(`Artifacts: ${directory} not found`);
}

const anvil = new AnvilAdapter('anvil-local', anvilRpc, { callGas });
const live = new LiveHub();
const verifier = new EvmVerifier(anvil, storage);

const labelFiles = new LabelFiles(labelPaths);
const names = Object.keys(await labelFiles.current()).length;
if (labelPaths.length > 0) console.log(`Labels: ${names} names from ${labelPaths.join(', ')}`);

// Verification steps run one after the other, so the artifacts are never read twice at the same time.
let verification = Promise.resolve();
const verifyLater = (step: () => Promise<void>) => {
  verification = verification.then(step).catch((error: unknown) => console.error(`Verification: ${String(error)}`));
};
// Named addresses are the contracts people look for first, and their creation may lie before the first indexed block.
// They are tried at start, when a label file changed and when new artifacts came in.
let triedNames: Readonly<Record<string, string>> | null = null;
const verifyNamed = async (again: boolean): Promise<number> => {
  const current = await labelFiles.current();
  if (!again && current === triedNames) return 0;
  triedNames = current;
  return verifier.verifyAddresses(Object.keys(current));
};

const indexer = new Indexer(anvil, storage, (event) => {
  live.publish(event);
  if (event.type !== 'blocks' || event.blocks.every((block) => block.transactionCount === 0)) return;
  verifyLater(async () => {
    // New contracts often come with a new build: then every contract not verified yet gets another try.
    const read = await artifacts.refresh();
    logArtifacts(read);
    const created = read.length > 0 ? await verifier.verifyCreatedContracts() : await verifier.verifyCreatedIn(event.blocks);
    const count = created + (await verifyNamed(read.length > 0));
    if (count > 0) live.publish({ type: 'verified', chainId: anvil.chain.id });
  });
}, { firstBlock, catchUpShare });


// Protects every change (time travel, mining, balances, sending as any address, uploads): one token per user, kept in a file.
const devToken = readOnly ? undefined : await devTokenFrom(process.env['HEARTH_DEV_TOKEN'], DEV_TOKEN_FILE);
// `off` on nodes whose memory is tight: Anvil keeps every saved state in memory.
const devSnapshots = process.env['HEARTH_DEV_SNAPSHOTS'] !== 'off';
const app = createApp({
  chains: [anvil],
  storage,
  live,
  labels: () => labelFiles.current(),
  sources: (artifactId) => artifacts.sourcesOf(artifactId),
  sourceLines: (artifact) => artifacts.sourceLinesOf(artifact),
  password,
  devToken,
  devSnapshots,
  hostnames,
  traceGas,
  // Every change in the log: on a shared chain the others want to know who moved the clock.
  onChange: (change) => console.log(`Change: ${change}`)
});
// The log names the file, not the token: logs may be read by more people than the controls are meant for.
console.log(
  readOnly
    ? 'Read-only: no changes (dev controls, sending, uploads); test runs still work'
    : process.env['HEARTH_DEV_TOKEN']
      ? 'Dev controls: token from HEARTH_DEV_TOKEN'
      : `Dev controls: token in ${DEV_TOKEN_FILE}; open /dev#token=<token> once per browser`
);
if (firstBlock !== 0n) {
  console.log(`Indexer: on a chain not read yet, starts ${firstBlock > 0n ? `at block ${firstBlock}` : `${-firstBlock} blocks before the head`}`);
}
if (catchUpShare < 100) console.log(`Indexer: catching up keeps the node busy ${catchUpShare} % of the time at most`);
console.log(`Host names: ${hostnames ? hostnames.join(', ') : 'any (the password guards Hearth)'}`);
// The built web app (npm run build:web) on the same port as the API. Paths such as
// /tx/0x… belong to the web app, so every other page request gets its index.html.
if (existsSync('web/dist')) {
  app.all('/api/*', (c) => c.json({ error: 'Not found' }, 404));
  app.use('/*', serveStatic({ root: 'web/dist' }));
  app.get('/*', serveStatic({ path: 'web/dist/index.html' }));
}

const https = tls ? { createServer, serverOptions: tls } : {};
// One server per address; the indexer starts once, with the first.
let started = false;
for (const host of hosts) {
  serve({ fetch: app.fetch, hostname: host, port, ...https }, (info) => {
    const shown = host.includes(':') ? `[${host}]` : host;
    console.log(`Hearth listens on ${tls ? 'https' : 'http'}://${shown}:${info.port}, indexing ${anvilRpc}`);
    if (started) return;
    started = true;
    if (unencrypted) console.warn('Password and dev token travel unencrypted: set HEARTH_TLS_CERT and HEARTH_TLS_KEY for HTTPS');
    indexer.start();
    // Contracts stored before the artifacts came in, and the named ones.
    verifyLater(async () => {
      const count = (await verifier.verifyCreatedContracts()) + (await verifyNamed(true));
      if (count === 0) return;
      console.log(`Verified ${count} contracts against the artifacts`);
      live.publish({ type: 'verified', chainId: anvil.chain.id });
    });
  });
}
