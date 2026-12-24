import type { Hono } from 'hono';
import { streamSSE } from 'hono/streaming';
import type { ApiContext } from '../context.ts';
import { plain } from '../http.ts';

/** Live updates as server-sent events. */
export function liveRoutes(app: Hono, ctx: ApiContext): void {
  const { live, chainOf, unknownChain } = ctx;

  // Server-sent events: `blocks` for new blocks, `reset` when the chain started again, `verified` when contracts got their names.
  app.get('/api/chains/:id/stream', (c) => {
    const chain = chainOf(c);
    if (!chain) return unknownChain(c);
    const id = chain.chain.id;
    // Behind nginx: without this header it buffers the stream, and new blocks reach the page only in bursts.
    c.header('X-Accel-Buffering', 'no');
    return streamSSE(c, async (stream) => {
      const unsubscribe = live.subscribe((event) => {
        if (event.chainId !== id) return;
        void stream.writeSSE({ event: event.type, data: JSON.stringify(plain(event)) });
      });
      stream.onAbort(unsubscribe);
      while (!stream.aborted) {
        await stream.writeSSE({ event: 'ping', data: '' });
        await stream.sleep(15000);
      }
      unsubscribe();
    });
  });
}
