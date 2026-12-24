import { Hono } from 'hono';
import { basicAuth } from 'hono/basic-auth';
import { bodyLimit } from 'hono/body-limit';
import { except } from 'hono/combine';
import { HTTPException } from 'hono/http-exception';
import { hostnameOf } from './access.ts';
import { LOGIN_LIMIT, LOGIN_WINDOW_MS, LoginAttempts } from './login-attempts.ts';
import { tokenMatches } from './time-travel.ts';
import { createContext, type AppDeps } from './context.ts';
import { CHANGING, MAX_BODY_BYTES, SECURE_HEADERS, clientOf, sameHost } from './http.ts';
import { chainRoutes } from './routes/chain.ts';
import { transactionsRoutes } from './routes/transactions.ts';
import { addressesRoutes } from './routes/addresses.ts';
import { tokensRoutes } from './routes/tokens.ts';
import { contractsRoutes } from './routes/contracts.ts';
import { callsRoutes } from './routes/calls.ts';
import { devRoutes } from './routes/dev.ts';
import { liveRoutes } from './routes/live.ts';

export type { AppDeps } from './context.ts';
export { TRACE_GAS } from './http.ts';

/** The HTTP API. Page, API and live updates share one port. */
export function createApp(deps: AppDeps): Hono {
  const { password, hostnames = null } = deps;
  const app = new Hono();
  // First of all, so that they cover everything added later, the page's files included.
  app.use(SECURE_HEADERS);
  // Before the password: a foreign name gets no login prompt that could fish for it.
  if (hostnames) {
    app.use(async (c, next) => {
      const name = hostnameOf(c.req.header('host'));
      if (!name || !hostnames.includes(name)) return c.text(`Hearth does not answer to ${name ?? 'a request without host name'}; see HEARTH_HOSTNAMES`, 403);
      await next();
    });
  }
  if (password) {
    // Guessing the password is slowed down per client: after too many failures it is turned away for a while.
    const logins = new LoginAttempts();
    app.use(async (c, next) => {
      const client = clientOf(c);
      const wait = logins.waitOf(client);
      if (wait > 0) return c.text('Too many failed logins; try again later', 429, { 'Retry-After': String(wait) });
      await next();
      if (!c.req.header('authorization')) return;
      if (c.res.status !== 401) logins.succeeded(client);
      else if (logins.failed(client)) console.warn(`Login: ${LOGIN_LIMIT} failed attempts from ${client}; turned away for ${LOGIN_WINDOW_MS / 60_000} minutes`);
    });
    app.use(basicAuth({ realm: 'Hearth', verifyUser: (_name, given) => tokenMatches(password, given) }));
  }
  // Bodies stay small; an artifact upload has its own, larger limit.
  const smallBodies = bodyLimit({ maxSize: MAX_BODY_BYTES, onError: (c) => c.json({ error: 'The request is larger than 1 MB' }, 413) });
  app.use('/api/*', except('/api/chains/:id/contracts/:address/verification', smallBodies));
  // An error no route expected: logged, and answered as JSON on the API, where the page reads JSON.
  app.onError((error, c) => {
    if (error instanceof HTTPException) return error.getResponse();
    console.error(`${c.req.method} ${c.req.path}: ${error.message.split('\n')[0]}`);
    return c.req.path.startsWith('/api/') ? c.json({ error: 'Internal error; the server log has the details' }, 500) : c.text('Internal error', 500);
  });
  // A web page may send plain text or forms to any address without asking; JSON from another page needs the
  // browser's permission, which Hearth never gives.
  app.use('/api/*', async (c, next) => {
    if (!CHANGING.has(c.req.method)) return next();
    if (!/^application\/json\b/i.test(c.req.header('content-type') ?? '')) return c.json({ error: 'Send JSON (content-type application/json)' }, 415);
    const origin = c.req.header('origin');
    if ((origin !== undefined && !sameHost(origin, c.req.header('host'))) || c.req.header('sec-fetch-site') === 'cross-site') {
      return c.json({ error: 'Changes come only from the page of this Hearth' }, 403);
    }
    return next();
  });

  const ctx = createContext(deps);
  chainRoutes(app, ctx);
  transactionsRoutes(app, ctx);
  addressesRoutes(app, ctx);
  tokensRoutes(app, ctx);
  contractsRoutes(app, ctx);
  callsRoutes(app, ctx);
  devRoutes(app, ctx);
  liveRoutes(app, ctx);
  return app;
}
