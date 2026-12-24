import type { Hono } from 'hono';
import { bodyLimit } from 'hono/body-limit';
import { decodeResult } from '../../families/evm/contract-io.ts';
import { decodeRevert } from '../../families/evm/decode.ts';
import type { ApiContext } from '../context.ts';
import { MAX_CALL_BYTES, plain, jsonBody } from '../http.ts';

/** Writing functions: tried without sending, or sent. */
export function callsRoutes(app: Hono, ctx: ApiContext): void {
  const { traceGas, changed, oneTraceAtATime, chainOf, unknownChain, devRoute, describedTrace, failedIn, timeOf, writingCall } = ctx;

  // Runs a writing function without sending it: what it would return or why it would fail, with its call tree, as of now
  // or of `timestamp`. Nothing changes, so no dev token is asked.
  app.post(
    '/api/chains/:id/addresses/:address/test-run',
    bodyLimit({ maxSize: MAX_CALL_BYTES, onError: (c) => c.json({ error: 'The arguments are larger than 256 KB' }, 413) }),
    async (c) => {
      const chain = chainOf(c);
      if (!chain) return unknownChain(c);
      if (!chain.capabilities.traces) return c.json({ error: `${chain.chain.name} offers no traces` }, 501);
      const raw = await jsonBody(c);
      const call = await writingCall(c, chain, raw);
      if ('refused' in call) return call.refused;
      const { timestamp, refused } = await timeOf(c, chain, raw);
      if (refused) return refused;

      let trace;
      const request = { ...call.transaction, ...(timestamp === undefined ? {} : { timestamp }) };
      try {
        trace = await chain.traceCall(request);
      } catch (error) {
        return c.json({ error: error instanceof Error ? error.message : String(error) }, 502);
      }
      const outputs = trace.error ? [] : decodeResult(call.fn, trace.output ?? '0x');
      const steps = chain.capabilities.opcodeTraces && failedIn(trace) && trace.gasUsed <= traceGas ? await oneTraceAtATime(() => chain.stepsOfCall(request)).catch(() => null) : null;
      return c.json(plain({ success: !trace.error, outputs, trace: await describedTrace(chain, trace, steps) }));
    }
  );

  // Sends a transaction to a writing function of a verified contract, from an account of the node or any address
  // (impersonated). It is tried first against the latest state; a call that would revert is not sent.
  app.post(
    '/api/chains/:id/addresses/:address/write',
    bodyLimit({ maxSize: MAX_CALL_BYTES, onError: (c) => c.json({ error: 'The arguments are larger than 256 KB' }, 413) }),
    devRoute(true, async (c, dev) => {
      const chain = chainOf(c)!;
      const call = await writingCall(c, chain, await jsonBody(c));
      if ('refused' in call) return call.refused;
      const { abi, transaction } = call;
      const trial = await chain.call(transaction);
      if (!trial.success) {
        return c.json(plain({ error: trial.error ?? 'The call would fail', revert: decodeRevert(trial.output, [abi]) }), 422);
      }
      const hash = (await dev.send(transaction)).toLowerCase();
      changed(c, `sent ${call.fn.name} to ${transaction.to} from ${transaction.from} in ${hash}`);
      return c.json({ hash });
    })
  );
}
