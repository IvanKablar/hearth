import type { Hono } from 'hono';
import { MAX_WAYPOINTS, WaypointsFull } from '../time-travel.ts';
import type { ApiContext } from '../context.ts';
import { ADDRESS, MAX_MINED_BLOCKS, plain, jsonBody } from '../http.ts';

/** The dev controls: state, accounts, time travel, mining and balances. */
export function devRoutes(app: Hono, ctx: ApiContext): void {
  const { devToken, changed, devRoute, wholeNumber } = ctx;

  // The dev chain now: its latest block and time, the waypoints to go back to, and whether changing is enabled.
  app.get(
    '/api/chains/:id/dev',
    devRoute(false, async (c, dev, travel) => 
      c.json(plain({ enabled: Boolean(devToken), snapshots: travel.snapshots, maxWaypoints: MAX_WAYPOINTS, latest: await dev.latest(), waypoints: await travel.waypoints() }))
    )
  );

  app.get('/api/chains/:id/dev/accounts', devRoute(false, async (c, dev) => c.json({ accounts: await dev.accounts() })));

  // Time travel: `to` a unix time or `by` seconds from the latest block, forwards or backwards; saves a waypoint first
  // unless snapshots are off.
  app.post(
    '/api/chains/:id/dev/time',
    devRoute(true, async (c, dev, travel) => {
      const { to, by } = ((await jsonBody(c)) ?? {}) as { to?: unknown; by?: unknown };
      const target = to !== undefined ? wholeNumber(to) : by !== undefined && wholeNumber(by) !== null ? (await dev.latest()).timestamp + wholeNumber(by)! : null;
      if (target === null || !Number.isSafeInteger(target) || target <= 0) {
        return c.json({ error: 'Expected `to` (unix seconds) or `by` (seconds, may be negative) giving a time after 1970' }, 400);
      }
      let waypoint;
      try {
        waypoint = await travel.jump(target);
      } catch (error) {
        if (error instanceof WaypointsFull) return c.json({ error: error.message }, 409);
        throw error;
      }
      changed(c, `clock moved to ${new Date(target * 1000).toISOString()}`);
      return c.json(plain({ waypoint, latest: await dev.latest() }));
    })
  );

  // Back to the chain as it was before a jump: state, blocks and time; later waypoints are gone.
  app.post(
    '/api/chains/:id/dev/back',
    devRoute(true, async (c, dev, travel) => {
      const { id } = ((await jsonBody(c)) ?? {}) as { id?: unknown };
      if (typeof id !== 'string' || !(await travel.back(id))) return c.json({ error: 'No such waypoint' }, 404);
      changed(c, 'chain back to the state before a jump');
      return c.json(plain({ latest: await dev.latest() }));
    })
  );

  app.post(
    '/api/chains/:id/dev/mine',
    devRoute(true, async (c, dev) => {
      const blocks = wholeNumber(((await jsonBody(c)) as { blocks?: unknown } | undefined)?.blocks ?? 1);
      if (blocks === null || blocks < 1 || blocks > MAX_MINED_BLOCKS) return c.json({ error: `Expected 1 to ${MAX_MINED_BLOCKS} blocks` }, 400);
      await dev.mine(blocks);
      changed(c, `${blocks} block(s) mined`);
      return c.json(plain({ latest: await dev.latest() }));
    })
  );

  app.post(
    '/api/chains/:id/dev/balance',
    devRoute(true, async (c, dev) => {
      const { address, wei } = ((await jsonBody(c)) ?? {}) as { address?: unknown; wei?: unknown };
      if (typeof address !== 'string' || !ADDRESS.test(address.toLowerCase())) return c.json({ error: 'Expected an address' }, 400);
      if (typeof wei !== 'string' || !/^\d+$/.test(wei)) return c.json({ error: 'Expected wei as a decimal string' }, 400);
      await dev.setBalance(address.toLowerCase(), BigInt(wei));
      changed(c, `balance of ${address.toLowerCase()} set to ${wei} wei`);
      return c.json({ address: address.toLowerCase(), wei });
    })
  );
}
