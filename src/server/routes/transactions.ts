import type { Hono } from 'hono';
import { decodeCall, decodeLog } from '../../families/evm/decode.ts';
import type { ApiContext } from '../context.ts';
import { HASH, plain, contractSummary } from '../http.ts';

/** A transaction with its decoded call, logs and transfers, and its call tree. */
export function transactionsRoutes(app: Hono, ctx: ApiContext): void {
  const { storage, traceGas, oneTraceAtATime, verifiedAt, chainOf, unknownChain, notFound, abisOf, tokenInfos, describedTrace, failedIn } = ctx;

  // A transaction with its decoded call, its logs (decoded where possible) and its token transfers.
  app.get('/api/chains/:id/transactions/:hash', async (c) => {
    const chain = chainOf(c);
    if (!chain) return unknownChain(c);
    const id = chain.chain.id;
    const hash = c.req.param('hash').toLowerCase();
    const transaction = HASH.test(hash) ? await storage.transaction(id, hash) : null;
    if (!transaction) return notFound(c, `Transaction ${hash}`);

    const target = transaction.to ?? transaction.createdContract;
    // A receiver that was not verified yet gets a try against the known artifacts.
    const contract = target ? await verifiedAt(id, target) : null;
    const logs = await storage.transactionLogs(id, hash);
    const abis = await abisOf(id, logs.map((log) => log.address));
    const tokenTransfers = await storage.transactionTokenTransfers(id, hash);
    return c.json(
      plain({
        transaction,
        contract: contractSummary(contract),
        call: contract && transaction.to ? decodeCall(transaction.input, contract.artifact.abi) : null,
        logs: logs.map((log) => ({ ...log, decoded: decodeLog(log.topics, log.data, abis.get(log.address) ?? null) })),
        tokenTransfers,
        tokens: await tokenInfos(chain, tokenTransfers.map((t) => t.token))
      })
    );
  });

  // The call tree of a transaction, asked from the node, with decoded calls and revert reasons.
  app.get('/api/chains/:id/transactions/:hash/trace', async (c) => {
    const chain = chainOf(c);
    if (!chain) return unknownChain(c);
    if (!chain.capabilities.traces) return c.json({ error: `${chain.chain.name} offers no traces` }, 501);
    const hash = c.req.param('hash').toLowerCase();
    if (!HASH.test(hash)) return c.json({ error: `${hash} is not a transaction hash` }, 400);
    const trace = await chain.trace(hash);
    if (!trace) return notFound(c, `Trace of ${hash}`);
    const steps = chain.capabilities.opcodeTraces && failedIn(trace) && trace.gasUsed <= traceGas ? await oneTraceAtATime(() => chain.steps(hash)).catch(() => null) : null;
    return c.json(plain({ trace: await describedTrace(chain, trace, steps) }));
  });
}
