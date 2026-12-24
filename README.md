<p align="center">
  <img src="docs/logo/hearth-avatar-1024.png" alt="Hearth logo" width="160">
</p>

# Hearth

A block explorer for local Anvil chains first, built to grow to other EVM chains and later Solana.

## Structure (modular monolith)

```
src/core/                     chain-independent model and interfaces (ChainAdapter, capabilities)
src/families/evm/             EVM family: reading over JSON-RPC (viem)
src/families/evm/adapters/    concrete chains, e.g. anvil/ (dev controls, resets)
src/indexer/                  reads a chain block by block, detects restarts (resets)
src/storage/                  postgres/ (and memory/ for tests)
src/server/                   HTTP API; page, API and live updates on one port
web/                          React single-page app (Vite)
```

Rules (enforced by `npm run lint`): the core knows no other module; chain families, indexer and storage only know
the core and not each other; the server wires them; the web app talks to the server over HTTP only. A later Solana family goes to `src/families/svm/`.

## Commands

```
npm run db:up        # local Postgres on 127.0.0.1:55432
npm run build:web    # the server then delivers the page on its own port
npm run server       # API, live updates and page on 127.0.0.1:7777
npm run web          # web app in development, /api is proxied to the server
npm run typecheck
npm run lint
npm test             # unit tests and an integration test with its own anvil (needs the anvil binary)
```

Settings of the server, from the environment:

| Variable | Default | What it does |
|---|---|---|
| `HEARTH_PORT` | 7777 | Port of page, API and live updates |
| `HEARTH_HOST` | 127.0.0.1 | Addresses to listen on, comma-separated, e.g. `127.0.0.1,::1` behind a proxy that reaches `localhost` by IPv4 or IPv6; see "Access from other machines" |
| `HEARTH_HOSTNAMES` | none | Further host names Hearth answers to, comma-separated (IPv6 in brackets) |
| `HEARTH_PASSWORD` | none | Password for other machines; or in `~/.hearth/password` |
| `HEARTH_TLS_CERT`, `HEARTH_TLS_KEY` | none | PEM files for HTTPS |
| `HEARTH_READ_ONLY` | off | `true`: no changes at all (dev controls, sending, uploads) |
| `HEARTH_DEV_TOKEN` | from `~/.hearth/dev-token` | Token for changes |
| `HEARTH_DEV_SNAPSHOTS` | on | `off`: time jumps save no state to go back to |
| `HEARTH_ANVIL_RPC` | http://127.0.0.1:8545 | The node |
| `HEARTH_DATABASE_URL` | postgres://hearth:hearth@127.0.0.1:55432/hearth | The database |
| `HEARTH_FIRST_BLOCK` | 0 | Where to start on a chain not read yet: a block number, or `-1000` for the last thousand blocks |
| `HEARTH_CATCH_UP_SHARE` | 100 | Percent of the time catching up may keep the node busy |
| `HEARTH_CALL_GAS` | 30000000 | Gas cap of calls, test runs and trials before sending |
| `HEARTH_TRACE_GAS` | 1000000 | Opcode steps (for source lines) only for runs up to this gas |
| `HEARTH_ARTIFACTS` | none | Artifact directories of Foundry or Hardhat projects, comma-separated, e.g. `../my-project/out,../other/artifacts` |
| `HEARTH_LABELS` | none | Files naming addresses, comma-separated; see "Names for addresses" |

`npm run db:up` takes the database password from `HEARTH_DB_PASSWORD` (`hearth` when unset; Postgres keeps the one
it was created with).
The Postgres storage test runs when `HEARTH_TEST_DATABASE_URL` is set; point it at a database of its own
(e.g. `…/hearth_test`), because a new schema version drops the tables a running Hearth reads. The contract test builds
`test/fixtures/contracts` with `forge build --offline` and is skipped without forge.

### Access from other machines

By default only this machine reaches Hearth and no login is needed. `HEARTH_HOST=0.0.0.0` lets other machines in. Hearth
then starts only with a password: in `~/.hearth/password` (create it with mode 0600) or `HEARTH_PASSWORD`. The browser
asks for it once (HTTP Basic Auth, any user name) and sends it along for page, API and live updates; a new password needs
a restart. Changing the chain still takes the dev token on top. After ten wrong passwords within 15 minutes a client is
turned away (429) until the 15 minutes are over. Behind a proxy on the same machine, e.g. nginx for HTTPS, the client is
the address the proxy sends in `X-Forwarded-For`; Hearth believes that header only from loopback.

`HEARTH_TLS_CERT` and `HEARTH_TLS_KEY` (PEM files; the certificate with its chain) switch the port to HTTPS. Without them
password and token travel unencrypted, and the log says so. A renewed certificate needs a restart.

Further guards, always on:

- **Host names.** While only this machine reaches Hearth, it answers only to `localhost`, `127.0.0.1`, `[::1]` and the
  names in `HEARTH_HOSTNAMES`. Otherwise a web page could point its own name at this machine and read Hearth through the
  visitor's browser (DNS rebinding). Open to other machines, it answers to the names in `HEARTH_HOSTNAMES`, or to any
  name when none are set, as the password guards it then.
- **Changes** (dev controls, sending, uploads) are taken only as JSON and only from Hearth's own page; other pages
  cannot send them through the visitor's browser. Each one is logged with the user name given at the login (any name
  works, so it names the person without accounts) and the address it came from; the password never. A request body
  may hold 1 MB, an artifact upload 10 MB.
- **Headers.** A Content-Security-Policy lets the page load scripts, styles, fonts and data only from Hearth, and no
  other page may frame it. There is no HSTS: it would bind every port of the host to HTTPS, other services included.

### Running on a shared server

When others use the same node, e.g. a team's dev chain:

- **Node.js** 24.24.0 or later (the security release of December 2026), e.g. in a container from the `node:24` image.
- **Container**: the `Dockerfile` builds the server with the web app (`docker build -t hearth .`), as a user without
  root. Hearth listens on 127.0.0.1, so start it with `--network host`; with `-p` it has to listen on `0.0.0.0` and
  then needs a password. Tight settings: `--read-only --tmpfs /tmp --cap-drop ALL --security-opt no-new-privileges
  --memory 512m --log-opt max-size=10m`.
- **Read-only** with `HEARTH_READ_ONLY=true`, unless everybody on the chain may move its clock and send as anyone.
- **Start block** `HEARTH_FIRST_BLOCK=-10000` and `HEARTH_CATCH_UP_SHARE=20`: a long-running chain is not read from its
  first block, and catching up leaves the node to the others most of the time.
- **Reach** Hearth through an SSH tunnel (`ssh -L 7777:127.0.0.1:7777 server`), so it keeps listening on 127.0.0.1 and
  no port is opened. Otherwise: password, HTTPS and `HEARTH_HOSTNAMES`.
- **Database** with its own password (`HEARTH_DB_PASSWORD`, and the same in `HEARTH_DATABASE_URL`).
- **Limits**: memory limits and log rotation for Hearth, Postgres and the node; every indexed block takes up room in
  the database, about a kilobyte for an empty one.
- **Install** with `npm ci --omit=dev --omit=optional --ignore-scripts` (TypeScript is only an optional peer of viem); `npm audit` should find nothing.
- **Sources**: with `HEARTH_ARTIFACTS`, everybody who reaches Hearth reads the contracts' sources.

## What runs today

The indexer reads every block of the Anvil chain into Postgres, up to 500 per tick: the block, its transactions and
the logs of their receipts. On a busy chain a tick reads fewer blocks, about 5000 transactions' worth, so the memory a
tick needs stays bounded. It ticks once per second; while it catches up with a long chain it reads without a pause, unless
`HEARTH_CATCH_UP_SHARE` is below 100. An
empty block costs one RPC call (`eth_getBlockByNumber` with transactions), a block with transactions two more however
many it has (`eth_getBlockReceipts` by block hash, `trace_block`); the calls of one tick travel together as a JSON-RPC
batch. Block, transactions, logs and cursor are written in
one database transaction.

When Anvil restarts, the stored cursor block no longer exists on the chain; the indexer clears the chain and
reads it again from its first block (`HEARTH_FIRST_BLOCK`, genesis by default). On a chain with reorgs it goes back to
the newest stored block the chain still has, at most 128 blocks deep, forgets what came after and reads on from there. The server sends `blocks`, `reset` and `verified` (contracts got their names) as
server-sent events.

The web app shows the newest blocks and transactions live, pages for a block, a transaction (with its logs)
and an address, and a search for block numbers, hashes and addresses. Balance and nonce of an address are read
live from the node at the latest block only, so no archive node is needed. Transactions of an address are
paged from a position (`before=<block>-<index>`), not by offset.

Everything in Postgres is derived from the chain. When the tables change, `SCHEMA_VERSION` goes up; on start
the tables are then dropped and the chain is read again.

Node 24 runs the server's TypeScript directly, so only erasable syntax is allowed and relative imports end in `.ts`.

### Tokens

Token transfers are read from the logs while indexing: `Transfer` with three topics is ERC-20, with four topics
ERC-721, and `TransferSingle`/`TransferBatch` are ERC-1155 (one entry per token id). Holders are computed from all
transfers since genesis (received minus sent; for ERC-721 the receiver of each token's last transfer), so no archive
node and no `balanceOf` per holder is needed. Tokens that change balances without events are shown wrong.
A token's page counts all its holders and lists the largest; an address's page lists what it holds of each token,
computed the same way.
Name, symbol and decimals are asked from the contract when a page needs them.

### Call traces and revert reasons

The call tree of a transaction comes from `debug_traceTransaction` with the `callTracer`, asked when the page opens it
(at once for failed transactions). Revert data is decoded as `Error(string)`, `Panic(code)` or a custom error of a
verified contract; an error raised in an inner call is explained in every frame it passes.

### Contracts created by contracts

Receipts name only the contract a transaction creates itself. Contracts that a contract creates (factories,
clones) appear only in the call traces. When a chain has `blockTraces` (Anvil), the indexer reads the traces of
every block with transactions with one `trace_block` call and keeps the creations that were not undone by a
failing call. That is one more call per such block: nothing on a local node, but on public chains only nodes with
a trace API answer it, and they cost, so adapters for public chains leave it off unless it is wanted.

Not every created contract is a program: some store data as code (e.g. code that starts with `00`,
the SSTORE2 pattern). They cannot be verified and stay unverified.

### Contract verification

A contract is verified by comparing its deployed code with a compiled artifact; no compiler runs. Immutables and
linked library addresses differ by nature, so their ranges (listed in Foundry and Hardhat 3 artifacts) are left out
on both sides, and so is the own address a deployed library carries in its first bytes. `full` means the code equals the artifact, metadata included; `partial` means only the metadata hash
differs (e.g. other comments). Hardhat 2 artifacts do not list immutables; contracts with immutables only match
with Foundry or Hardhat 3 artifacts.

Artifacts come from the `HEARTH_ARTIFACTS` directories (build info and debug files are skipped) or as an
upload on a contract's page. An upload needs the dev token: its ABI is taken as it is, so it could name functions
falsely. It only improves a verification: a full match stays, and a partial one is not swapped for another partial one. The directories are read at start and again when a new block with transactions
arrives and a build has added, removed or rewritten an artifact file since; then every contract not verified yet
gets another try. Checking costs only a file listing. Contracts are verified when their block is indexed, those
created by other contracts (factories) included; a contract's page shows who created it in which transaction.
With a verified contract, calls, logs
and errors are decoded with its ABI; well-known token events are decoded without one. After a chain reset the
verifications are forgotten (Anvil reuses addresses), the artifacts stay.

Contracts created before the first indexed block (`HEARTH_FIRST_BLOCK`) are verified when their page is opened.
Named addresses (`HEARTH_LABELS`) are tried at start and whenever a label file or the artifacts change, so they are
listed without being opened. The contracts page also lists the contracts Hearth saw but did not verify: created in the
indexed blocks, emitting events there (on chains meant for it) or named. Each build of a contract is kept as its
own artifact, and the list shows a version (a hash of the code) and when each contract was created. A contract
from an older build matches once that build is added as another directory in `HEARTH_ARTIFACTS`.

### Source code

A verified contract's page shows the sources it was built from, as a file tree with line numbers (`#L42` marks a
line). Hearth takes them from the build, nothing is compiled or fetched:

- Hardhat 2 and 3: the build info the artifact names holds every file of the compilation.
- Foundry: its build info holds no sources, but the artifact's metadata lists each file with its hash. Hearth reads
  the files from the project (the folder with `foundry.toml` above the artifact directory) and shows only those
  whose hash still matches, so what is shown is what was compiled.

Files that cannot be shown are listed with the reason (changed since the build, not found, build info gone). An
uploaded artifact brings no sources.

With the build's source map, Hearth points from what happened to where it is written:

- Every function of a verified contract links to the line it is defined at, a public variable's getter to its
  declaration; so does every call in a call tree. The dispatcher's jump for the selector gives the place.
- A failed call, in a transaction or a test run, links to the line it stopped at: the revert, or for an error passed
  up from an inner call, the call that failed. This takes the run's steps on opcode level (`opcodeTraces`), which
  costs nothing on Anvil. Anvil keeps the steps of mined transactions only when started with `--steps-tracing`;
  otherwise Hearth runs the transaction again as a call on the state before its block, which is the same run when
  it came first in its block. Where that run does not match the call tree, no line is shown. Nodes send every step at
  once and ignore step limits, so Hearth asks for them only for runs up to `HEARTH_TRACE_GAS` (a step costs at least one
  gas) and one run at a time.


### Read contract

The page of a verified contract lists its reading functions (`view`, `pure`). Each can be called with arguments
typed into a form; arrays and structs are typed as JSON. The call runs against the latest state (`eth_call`) and
sends no transaction; the answer is decoded with the ABI, a revert with the contract's errors. One button reads all
functions without arguments at once. Cost: one `eth_call` per function read.

### Events

The page of an address lists the events it emitted, newest first and page by page, decoded with its ABI when it is
verified and as well-known token events otherwise. They come from the stored logs; the node is not asked.

### Live events of all contracts (Anvil only)

`/events` lists the events of all contracts, newest first, and new ones appear by themselves, so a process over several
contracts can be followed on one page. It can be narrowed to a contract and an event; the filter is part of the
address (`/events?contract=0x…&event=Transfer`). An event the contract's own ABI does not know is named by the other
verified contracts, e.g. when it comes from behind a proxy. Everything comes from the stored logs.

**This is a feature for Anvil only** (capability `chainEvents`): on a real chain far too many events arrive to be read,
and every look at the page searches all logs for what there is to choose from. There it is neither linked nor served.

### Names for addresses

`HEARTH_LABELS` names files that give addresses a name: `KEY=0x…` lines as in a deployment's env output
(`PRICE_FEED` becomes "Price feed", a trailing `_ADDRESS` is dropped) or JSON `{ "0x…": "Name" }`. Every
address shown on a page then appears by its name, with the address in the tooltip. The files are read again when they
change, so a new deployment's names appear without a restart.

### Gas per function

A contract's page sums the gas of the transactions sent straight to it, per called function: calls, reverted calls,
average and most gas. Calls made by other contracts are not counted (they are not transactions of their own). It comes
from the stored transactions; the node is not asked.

### Test run at another time

The functions of a verified contract have a date field, "As if it were". Reading functions are then called with that
block time, and "Test run" next to a writing function shows what it would return or why it would fail, with its call
tree. Nothing is sent and the chain's clock stays where it is, so it disturbs nobody on a shared chain and needs no dev
token. Nodes take the time as a block override of `eth_call` and `debug_traceCall`; Hearth checks once whether the node
really uses it and refuses otherwise. Limits: one call against today's state (what would have to happen until then is
missing), the block number stays the latest one, and rules outside the chain are not seen.

Contracts keep dates as unix seconds. A whole number between 2001 and 2100 whose name says it is a date (`unlockTime`,
`releaseDate`, `deadline`, …) is therefore shown with its date, lists of them included. On the page of an address such a
date can be taken over into the date field, and on a dev chain the clock can be moved there (dev token; the page first
says from when to when). Structs are shown member by member, so their dates are found too.

### Control panel (dev chains)

On a chain with dev controls (Anvil) the control panel moves the clock and changes the chain:

- **Forward**: by an hour, a day, 30 days, a year, or to a chosen time.
- **Back**: by an hour, a day, 30 days, to now, or to a chosen time. Only the clock goes back; every transaction stays
  and block times then run backwards (`evm_setTime`; `evm_setNextBlockTimestamp` refuses earlier times).
- **State before a jump**: before every jump Hearth saves the whole chain (`evm_snapshot`). Going back
  (`evm_revert`) restores state, blocks and time and drops everything after, later waypoints included. Hearth then
  reads the chain again; backends that remember events should be restarted. Waypoints of a chain that restarted are
  dropped. Anvil keeps every saved state in memory until it restarts, also when Hearth restarts and forgets its waypoints.
  So Hearth keeps at most ten: a further jump is refused (409) until it goes back to one. On a node others use as well,
  `HEARTH_DEV_SNAPSHOTS=off` leaves the saving out; jumps then only move the clock.
- Mine up to 20 blocks and set an address's ether balance.

Changing needs a token (so do sending and uploads), which the page sends in the `x-hearth-dev-token` header (a custom header, so other web pages
cannot send requests to the panel without the browser asking first). Hearth creates one at random in
`~/.hearth/dev-token` at the first start, readable by its user only, and keeps it; `HEARTH_DEV_TOKEN` overrides it. The log
names the file, not the token. Enter it once per browser in the panel, or open `/dev#token=<token>` (the part after `#`
stays in the browser and is never sent). With `HEARTH_READ_ONLY=true` there is no token and nothing changes: the panel
shows the clock, writing functions offer only the test run, and uploads are off.

### Write contract (dev chains)

On a dev chain the page of a verified contract also lists its writing functions. A call is tried first against the
latest state (`eth_call` from the chosen sender); one that would revert is not sent and its error is shown. Otherwise
it goes out from an account the node signs for or, impersonated (`anvil_impersonateAccount`), from any address, which
then needs ether for the gas. Sending needs the dev token like the control panel.

### Storage

When the build gave a storage layout (Foundry: `extra_output = ["storageLayout"]`; Hardhat: `storageLayout` in the
`outputSelection`, read from the build info), the page of a verified contract reads its state variables by name, also
those without a getter: packed values, strings and byte arrays (long ones from their data slots, up to 1 KB), structs
member by member. Mappings cannot be listed and dynamic arrays show their length. Cost: one `eth_getStorageAt` per slot,
on request.

## Look and themes

Colours, fonts and sizes are values (`web/src/styles/tokens.css`), and a theme (`web/src/styles/themes/<id>.css`) is
one file that sets the colours. Components use the values only, so a theme can be exchanged without touching them.
There are two: **Forge** (dark) and **Ash** (light). The menu in the header chooses one or follows the system; the
choice stays in the browser.

A new theme needs three things: a file that sets the same values for `[data-theme='<id>']`, its import in
`web/src/styles/index.css` and an entry in `web/src/themes.ts`. `test/themes.test.ts` checks that every theme sets the
same values, that text keeps a contrast of at least 4.5 to 1 and that no colour is written anywhere else.

- **Heat stands for time and action.** New blocks glow and cool down over the next ones; orange also marks buttons
  that change something. Links are blue, whatever only reads has a quiet button.
- **Marks for addresses.** Each address has a small mark made from all its digits, so equal ones can be spotted without
  reading hex. Pointing at an address lights up every other place that shows it. A mark is an aid, not a proof.
- **What went wrong stands out.** A success is only a check; a revert colours its row and its status.
- `/` goes to the search. Styles of one component sit next to it as a CSS module.

The fonts are Ubuntu Sans and Ubuntu Sans Mono (licence in `web/src/styles/fonts/LICENCE.txt`). Hearth serves them
itself; the page loads nothing from elsewhere.
