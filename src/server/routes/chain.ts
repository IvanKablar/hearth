import type { Hono } from 'hono';
import type { ApiContext } from '../context.ts';
import { ADDRESS, HASH, NUMBER, plain, limitOf } from '../http.ts';

/** Health, the chains, their names for addresses, blocks, the newest transactions and the search. */
export function chainRoutes(app: Hono, ctx: ApiContext): void {
  const { chains, storage, labels, devToken, chainOf, unknownChain, notFound, withMethods } = ctx;

  app.get('/api/health', (c) => c.json({ status: 'ok' }));

  // `readOnly`: this Hearth takes no changes at all, so the page offers none.
  // With the oldest stored block: what was created before it is not known to Hearth.
  app.get('/api/chains', async (c) =>
    c.json(
      plain(
        await Promise.all(
          chains.map(async ({ chain, capabilities }) => ({ ...chain, capabilities, readOnly: !devToken, firstBlock: await storage.firstBlock(chain.id) }))
        )
      )
    )
  );

  // Names for addresses of the chain: address → name.
  app.get('/api/chains/:id/labels', async (c) => {
    const chain = chainOf(c);
    if (!chain) return unknownChain(c);
    return c.json(labels ? await labels(chain.chain.id) : {});
  });

  app.get('/api/chains/:id/blocks', async (c) => {
    const chain = chainOf(c);
    if (!chain) return unknownChain(c);
    return c.json(plain(await storage.latestBlocks(chain.chain.id, limitOf(c, 20))));
  });

  // A block by number or hash, with its transactions.
  app.get('/api/chains/:id/blocks/:ref', async (c) => {
    const chain = chainOf(c);
    if (!chain) return unknownChain(c);
    const ref = c.req.param('ref').toLowerCase();
    const id = chain.chain.id;
    const block = NUMBER.test(ref)
      ? await storage.block(id, BigInt(ref))
      : HASH.test(ref)
        ? await storage.blockByHash(id, ref)
        : null;
    if (!block) return notFound(c, `Block ${ref}`);
    return c.json(plain({ block, transactions: await withMethods(id, await storage.blockTransactions(id, block.number)) }));
  });

  app.get('/api/chains/:id/transactions', async (c) => {
    const chain = chainOf(c);
    if (!chain) return unknownChain(c);
    const id = chain.chain.id;
    return c.json(plain(await withMethods(id, await storage.latestTransactions(id, limitOf(c, 20)))));
  });

  // What a search term points at: a block number, a transaction or block hash, or an address.
  app.get('/api/chains/:id/search', async (c) => {
    const chain = chainOf(c);
    if (!chain) return unknownChain(c);
    const term = (c.req.query('q') ?? '').trim().toLowerCase();
    const id = chain.chain.id;
    if (NUMBER.test(term) && (await storage.block(id, BigInt(term)))) return c.json({ kind: 'block', id: term });
    if (HASH.test(term) && (await storage.transaction(id, term))) return c.json({ kind: 'transaction', id: term });
    if (HASH.test(term) && (await storage.blockByHash(id, term))) return c.json({ kind: 'block', id: term });
    if (ADDRESS.test(term)) return c.json({ kind: 'address', id: term });
    return c.json({ error: `Nothing found for "${term}"` }, 404);
  });
}
