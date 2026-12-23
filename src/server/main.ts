import { existsSync } from 'node:fs';
import { createServer } from 'node:https';
import { serve } from '@hono/node-server';
import { serveStatic } from '@hono/node-server/serve-static';
import { AnvilAdapter } from '../families/evm/adapters/anvil/anvil-adapter.ts';
import { ArtifactDirectories, EvmVerifier } from '../families/evm/verifier.ts';
import { Indexer } from '../indexer/indexer.ts';
import { PostgresStorage } from '../storage/postgres/postgres-storage.ts';
import { accessFrom, PASSWORD_FILE } from './access.ts';
import { createApp } from './app.ts';
import { DEV_TOKEN_FILE, devTokenFrom } from './dev-token.ts';
import { LabelFiles } from './labels.ts';
import { LiveHub } from './live.ts';

// Wiring of the modules. Configuration comes from the environment.
const port = Number(process.env['HEARTH_PORT'] ?? 7777);
const { host, password, tls, unencrypted } = await accessFrom(process.env, PASSWORD_FILE);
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

const anvil = new AnvilAdapter('anvil-local', anvilRpc);
const live = new LiveHub();
const verifier = new EvmVerifier(anvil, storage);

// Verification steps run one after the other, so the artifacts are never read twice at the same time.
let verification = Promise.resolve();
const verifyLater = (step: () => Promise<void>) => {
  verification = verification.then(step).catch((error: unknown) => console.error(`Verification: ${String(error)}`));
};

const indexer = new Indexer(anvil, storage, (event) => {
  live.publish(event);
  if (event.type !== 'blocks' || event.blocks.every((block) => block.transactionCount === 0)) return;
  verifyLater(async () => {
    // New contracts often come with a new build: then every contract not verified yet gets another try.
    const read = await artifacts.refresh();
    logArtifacts(read);
    const count = read.length > 0 ? await verifier.verifyCreatedContracts() : await verifier.verifyCreatedIn(event.blocks);
    if (count > 0) live.publish({ type: 'verified', chainId: anvil.chain.id });
  });
});

const labelFiles = new LabelFiles(labelPaths);
const names = Object.keys(await labelFiles.current()).length;
if (labelPaths.length > 0) console.log(`Labels: ${names} names from ${labelPaths.join(', ')}`);

// Protects the dev controls (time travel, mining, balances, sending as any address): one token per user, kept in a file.
const devToken = await devTokenFrom(process.env['HEARTH_DEV_TOKEN'], DEV_TOKEN_FILE);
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
  devSnapshots
});
// The log names the file, not the token: logs may be read by more people than the controls are meant for.
console.log(
  process.env['HEARTH_DEV_TOKEN']
    ? 'Dev controls: token from HEARTH_DEV_TOKEN'
    : `Dev controls: token in ${DEV_TOKEN_FILE}; open /dev#token=<token> once per browser`
);
// The built web app (npm run build:web) on the same port as the API. Paths such as
// /tx/0x… belong to the web app, so every other page request gets its index.html.
if (existsSync('web/dist')) {
  app.all('/api/*', (c) => c.json({ error: 'Not found' }, 404));
  app.use('/*', serveStatic({ root: 'web/dist' }));
  app.get('/*', serveStatic({ path: 'web/dist/index.html' }));
}

const https = tls ? { createServer, serverOptions: tls } : {};
serve({ fetch: app.fetch, hostname: host, port, ...https }, (info) => {
  console.log(`Hearth listens on ${tls ? 'https' : 'http'}://${host}:${info.port}, indexing ${anvilRpc}`);
  if (unencrypted) console.warn('Password and dev token travel unencrypted: set HEARTH_TLS_CERT and HEARTH_TLS_KEY for HTTPS');
  indexer.start();
  // Contracts stored before the artifacts came in.
  verifyLater(async () => {
    const count = await verifier.verifyCreatedContracts();
    if (count === 0) return;
    console.log(`Verified ${count} contracts against the artifacts`);
    live.publish({ type: 'verified', chainId: anvil.chain.id });
  });
});
