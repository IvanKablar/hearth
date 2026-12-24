import type { Hono } from 'hono';
import type { ApiContext } from '../context.ts';
import { ADDRESS, plain, limitOf, transferPosition, contractSummary } from '../http.ts';

/** A token: what it says about itself, its holders and its transfers. */
export function tokensRoutes(app: Hono, ctx: ApiContext): void {
  const { storage, verifiedAt, chainOf, unknownChain, notFound, notAnAddress } = ctx;

  // A token: what it says about itself now, its standard, its holders and its newest transfers.
  app.get('/api/chains/:id/tokens/:address', async (c) => {
    const chain = chainOf(c);
    if (!chain) return unknownChain(c);
    const id = chain.chain.id;
    const address = c.req.param('address').toLowerCase();
    if (!ADDRESS.test(address)) return notAnAddress(c, address);
    const standard = await storage.tokenStandard(id, address);
    if (!standard) return notFound(c, `Token ${address}`);
    return c.json(
      plain({
        address,
        standard,
        info: await chain.tokenInfo(address).catch(() => null),
        contract: contractSummary(await verifiedAt(id, address)),
        holders: await storage.tokenHolders(id, address, limitOf(c, 50)),
        holderCount: await storage.tokenHolderCount(id, address)
      })
    );
  });

  app.get('/api/chains/:id/tokens/:address/transfers', async (c) => {
    const chain = chainOf(c);
    if (!chain) return unknownChain(c);
    const address = c.req.param('address').toLowerCase();
    if (!ADDRESS.test(address)) return notAnAddress(c, address);
    const limit = limitOf(c, 25);
    const transfers = await storage.tokenTransfers(chain.chain.id, address, limit, transferPosition(c.req.query('before')));
    const last = transfers.at(-1);
    const next = transfers.length === limit && last ? `${last.blockNumber}-${last.logIndex}-${last.batchIndex}` : null;
    return c.json(plain({ transfers, next }));
  });
}
