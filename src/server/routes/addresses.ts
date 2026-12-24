import type { Hono } from 'hono';
import type { EvmLog } from '../../core/index.ts';
import { decodeLog, eventsByTopic } from '../../families/evm/decode.ts';
import type { ApiContext } from '../context.ts';
import { ADDRESS, plain, limitOf, transactionPosition, logPosition, transferPosition, contractSummary } from '../http.ts';

/** An address: its state and transactions, the events it emitted, the events of all contracts, its tokens. */
export function addressesRoutes(app: Hono, ctx: ApiContext): void {
  const { storage, verifiedAt, chainOf, unknownChain, notAnAddress, withMethods, tokenInfos } = ctx;

  // An address: its current state, read live from the node, its contract and its transactions page by page.
  app.get('/api/chains/:id/addresses/:address', async (c) => {
    const chain = chainOf(c);
    if (!chain) return unknownChain(c);
    const id = chain.chain.id;
    const address = c.req.param('address').toLowerCase();
    if (!ADDRESS.test(address)) return notAnAddress(c, address);
    const limit = limitOf(c, 25);
    const transactions = await storage.addressTransactions(id, address, limit, transactionPosition(c.req.query('before')));
    const last = transactions.at(-1);
    const next = transactions.length === limit && last ? `${last.blockNumber}-${last.index}` : null;
    // Without the node the stored transactions are still worth showing.
    const account = await chain.account(address).catch(() => null);
    const contract = account?.isContract ? await verifiedAt(id, address) : null;
    return c.json(
      plain({
        address,
        account,
        contract: contractSummary(contract),
        creation: await storage.contractCreation(id, address),
        tokenStandard: await storage.tokenStandard(id, address),
        transactions: await withMethods(id, transactions),
        next
      })
    );
  });

  // The events a contract emitted, newest first, decoded with its ABI where it is verified.
  app.get('/api/chains/:id/addresses/:address/logs', async (c) => {
    const chain = chainOf(c);
    if (!chain) return unknownChain(c);
    const address = c.req.param('address').toLowerCase();
    if (!ADDRESS.test(address)) return notAnAddress(c, address);
    const limit = limitOf(c, 25);
    const logs = await storage.addressLogs(chain.chain.id, address, limit, logPosition(c.req.query('before')));
    const last = logs.at(-1);
    const next = logs.length === limit && last ? `${last.blockNumber}-${last.index}` : null;
    const abi = (await storage.verifiedContract(chain.chain.id, address))?.artifact.abi ?? null;
    return c.json(plain({ logs: logs.map((log) => ({ ...log, decoded: decodeLog(log.topics, log.data, abi) })), next }));
  });

  // The events of all contracts, newest first; `address` and `event` (a name) narrow them. Anvil only. An event the
  // contract's own ABI does not know is decoded with the other verified ones, e.g. behind a proxy.
  app.get('/api/chains/:id/events', async (c) => {
    const chain = chainOf(c);
    if (!chain) return unknownChain(c);
    if (!chain.capabilities.chainEvents) return c.json({ error: `${chain.chain.name} does not list the events of all contracts` }, 501);
    const id = chain.chain.id;
    const address = c.req.query('address')?.toLowerCase();
    if (address !== undefined && !ADDRESS.test(address)) return notAnAddress(c, address);
    const event = c.req.query('event');
    const limit = limitOf(c, 50);

    const contracts = new Map((await storage.verifiedContracts(id)).map((contract) => [contract.address, contract.artifact]));
    const known = eventsByTopic([...new Map([...contracts.values()].map((artifact) => [artifact.id, artifact.abi])).values()]);
    const topics = event === undefined ? undefined : [...known].filter(([, { name }]) => name === event).map(([topic]) => topic);
    const logs = await storage.chainLogs(id, limit, { address, topics }, logPosition(c.req.query('before')));
    const last = logs.at(-1);

    // What there is to choose from: every contract that emitted something, with the names of its events.
    const emitters = new Map<string, Set<string>>();
    for (const { address: emitter, topic0 } of await storage.emittedEvents(id)) {
      const names = emitters.get(emitter) ?? new Set();
      const name = topic0 && known.get(topic0)?.name;
      if (name) names.add(name);
      emitters.set(emitter, names);
    }
    const named = (log: EvmLog) => {
      const other = known.get(log.topics[0] ?? '');
      return decodeLog(log.topics, log.data, contracts.get(log.address)?.abi ?? null) ?? (other ? decodeLog(log.topics, log.data, [other]) : null);
    };
    return c.json(
      plain({
        logs: logs.map((log) => ({ ...log, decoded: named(log) })),
        next: logs.length === limit && last ? `${last.blockNumber}-${last.index}` : null,
        emitters: [...emitters].map(([emitter, names]) => ({ address: emitter, contract: contracts.get(emitter)?.name ?? null, events: [...names].sort() }))
      })
    );
  });

  app.get('/api/chains/:id/addresses/:address/token-transfers', async (c) => {
    const chain = chainOf(c);
    if (!chain) return unknownChain(c);
    const address = c.req.param('address').toLowerCase();
    if (!ADDRESS.test(address)) return notAnAddress(c, address);
    const limit = limitOf(c, 25);
    const transfers = await storage.addressTokenTransfers(chain.chain.id, address, limit, transferPosition(c.req.query('before')));
    const last = transfers.at(-1);
    const next = transfers.length === limit && last ? `${last.blockNumber}-${last.logIndex}-${last.batchIndex}` : null;
    return c.json(plain({ transfers, next, tokens: await tokenInfos(chain, transfers.map((t) => t.token)) }));
  });

  // What the address holds of each token, computed from the stored transfers, with what the tokens say about themselves.
  app.get('/api/chains/:id/addresses/:address/token-balances', async (c) => {
    const chain = chainOf(c);
    if (!chain) return unknownChain(c);
    const address = c.req.param('address').toLowerCase();
    if (!ADDRESS.test(address)) return notAnAddress(c, address);
    const balances = await storage.addressTokenBalances(chain.chain.id, address);
    return c.json(plain({ balances, tokens: await tokenInfos(chain, balances.map((b) => b.token)) }));
  });
}
