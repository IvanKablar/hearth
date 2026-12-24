import type { Hono } from 'hono';
import { toFunctionSelector, type Abi, type AbiFunction } from 'viem';
import { bodyLimit } from 'hono/body-limit';
import { ArgumentError, contractFunctions, decodeResult, encodeCall, findFunction, type ContractFunction } from '../../families/evm/contract-io.ts';
import { decodeRevert, signatureOf } from '../../families/evm/decode.ts';
import { readStorage } from '../../families/evm/storage-layout.ts';
import { parseArtifact } from '../../families/evm/verification.ts';
import type { ApiContext } from '../context.ts';
import { ADDRESS, MAX_CALL_BYTES, MAX_ARTIFACT_BYTES, plain, limitOf, contractPosition, contractSummary, jsonBody, callBody, reads } from '../http.ts';

/** Verified contracts: functions, reading calls, state, sources, gas, the lists of contracts and uploads. */
export function contractsRoutes(app: Hono, ctx: ApiContext): void {
  const { storage, labels, sources, changed, changeRefused, verifiers, verifiedAt, chainOf, unknownChain, notFound, notAnAddress, linesOf, timeOf, creationsOf } = ctx;

  // The functions of a verified contract: those that only read and those that change state.
  app.get('/api/chains/:id/addresses/:address/functions', async (c) => {
    const chain = chainOf(c);
    if (!chain) return unknownChain(c);
    const address = c.req.param('address').toLowerCase();
    if (!ADDRESS.test(address)) return notAnAddress(c, address);
    const contract = await verifiedAt(chain.chain.id, address);
    if (!contract) return notFound(c, `Verified contract ${address}`);
    const { abi } = contract.artifact;
    const lines = await linesOf(contract);
    // Each function with the line it is defined at, where the build left its source map.
    const withSource = (fn: ContractFunction) => {
      const found = lines ? findFunction(abi, fn.signature) : null;
      return { ...fn, source: found ? lines!.ofFunction(toFunctionSelector(found), found.name) : null };
    };
    const { reads: readable, writes } = contractFunctions(abi);
    return c.json({ reads: readable.map(withSource), writes: writes.map(withSource) });
  });

  // Calls a reading function of a verified contract against the latest state, as of now or of `timestamp`; sends no transaction.
  app.post(
    '/api/chains/:id/addresses/:address/read',
    bodyLimit({ maxSize: MAX_CALL_BYTES, onError: (c) => c.json({ error: 'The arguments are larger than 256 KB' }, 413) }),
    async (c) => {
      const chain = chainOf(c);
      if (!chain) return unknownChain(c);
      const address = c.req.param('address').toLowerCase();
      if (!ADDRESS.test(address)) return notAnAddress(c, address);
      const raw = await jsonBody(c);
      const body = callBody(raw);
      if (!body) return c.json({ error: 'Expected JSON with signature and args' }, 400);
      const { timestamp, refused } = await timeOf(c, chain, raw);
      if (refused) return refused;
      const contract = await verifiedAt(chain.chain.id, address);
      if (!contract) return notFound(c, `Verified contract ${address}`);
      const { abi } = contract.artifact;
      const fn = findFunction(abi, body.signature);
      if (fn && !reads(fn.stateMutability)) return c.json({ error: `${body.signature} changes state; it cannot be read` }, 400);

      let call;
      try {
        call = encodeCall(abi, body.signature, body.args);
      } catch (error) {
        if (error instanceof ArgumentError) return c.json({ error: error.message }, 400);
        throw error;
      }
      const result = await chain.call({ to: address, data: call.data, ...(timestamp === undefined ? {} : { timestamp }) });
      if (!result.success) {
        return c.json(plain({ error: result.error ?? 'The call failed', revert: decodeRevert(result.output, [abi]) }), 422);
      }
      try {
        return c.json(plain({ outputs: decodeResult(call.fn, result.output ?? '0x') }));
      } catch {
        return c.json({ error: `The answer does not fit the outputs of ${body.signature}`, output: result.output }, 502);
      }
    }
  );

  // The state variables of a verified contract, read now by the storage layout of its artifact.
  app.get('/api/chains/:id/addresses/:address/storage', async (c) => {
    const chain = chainOf(c);
    if (!chain) return unknownChain(c);
    const address = c.req.param('address').toLowerCase();
    if (!ADDRESS.test(address)) return notAnAddress(c, address);
    const contract = await verifiedAt(chain.chain.id, address);
    if (!contract) return notFound(c, `Verified contract ${address}`);
    const layout = contract.artifact.storageLayout;
    if (!layout) return c.json({ layout: false, variables: [] });
    return c.json({ layout: true, variables: await readStorage(layout, (slot) => chain.storageAt(address, slot)) });
  });

  // The sources a verified contract was built from, read from the build whose artifact verified it.
  app.get('/api/chains/:id/addresses/:address/sources', async (c) => {
    const chain = chainOf(c);
    if (!chain) return unknownChain(c);
    const address = c.req.param('address').toLowerCase();
    if (!ADDRESS.test(address)) return notAnAddress(c, address);
    const contract = await verifiedAt(chain.chain.id, address);
    if (!contract) return notFound(c, `Verified contract ${address}`);
    const found = sources ? await sources(contract.artifact.id).catch(() => null) : null;
    if (!found) {
      return c.json({ error: `The sources of ${contract.artifact.name} are not at hand: they come with the builds in HEARTH_ARTIFACTS, not with an uploaded artifact` }, 404);
    }
    return c.json(found);
  });

  // Gas per called function of a contract, from the transactions sent straight to it; named with its ABI when verified.
  app.get('/api/chains/:id/addresses/:address/gas', async (c) => {
    const chain = chainOf(c);
    if (!chain) return unknownChain(c);
    const id = chain.chain.id;
    const address = c.req.param('address').toLowerCase();
    if (!ADDRESS.test(address)) return notAnAddress(c, address);
    const abi = (await storage.verifiedContract(id, address))?.artifact.abi ?? [];
    const names = new Map<string, string>(
      (abi as Abi)
        .filter((item): item is AbiFunction => item.type === 'function')
        .map((fn) => [toFunctionSelector(fn), signatureOf(fn.name, fn.inputs)])
    );
    const stats = await storage.functionGas(id, address);
    return c.json(
      plain(
        stats.map((stat) => ({
          ...stat,
          function: stat.selector === '0x' ? null : (names.get(stat.selector) ?? null),
          averageGas: stat.totalGas / BigInt(stat.calls)
        }))
      )
    );
  });

  // All verified contracts of the chain, with when they were created.
  app.get('/api/chains/:id/contracts', async (c) => {
    const chain = chainOf(c);
    if (!chain) return unknownChain(c);
    const contracts = await storage.verifiedContracts(chain.chain.id);
    const creations = await creationsOf(chain.chain.id, contracts.map((contract) => contract.address));
    return c.json(plain(contracts.map((contract) => ({ ...contractSummary(contract), creation: creations.get(contract.address) ?? null }))));
  });

  // Contracts Hearth has seen but not verified, most recently active first; opening one tries the verification.
  // Named addresses with code come first on the first page when the stored blocks never saw them.
  app.get('/api/chains/:id/contracts/unverified', async (c) => {
    const chain = chainOf(c);
    if (!chain) return unknownChain(c);
    const id = chain.chain.id;
    const events = chain.capabilities.chainEvents;
    const limit = limitOf(c, 50);
    const before = contractPosition(c.req.query('before'));
    const seen = await storage.unverifiedContracts(id, limit, { events, before });
    const named: string[] = [];
    if (!before && labels) {
      const names = Object.keys(await labels(id));
      const verified = new Set((await storage.verifiedContracts(id, names)).map((contract) => contract.address));
      for (const address of names) {
        if (verified.has(address)) continue;
        const inBlocks = (await storage.contractCreation(id, address)) || (events && (await storage.addressLogs(id, address, 1)).length > 0);
        if (!inBlocks && (await chain.account(address).catch(() => null))?.isContract) named.push(address);
      }
    }
    const creations = await creationsOf(id, seen.map((contract) => contract.address));
    const last = seen.at(-1);
    return c.json(
      plain({
        contracts: [
          ...named.map((address) => ({ address, seenAs: 'named', lastBlock: null, creation: null })),
          ...seen.map(({ address, lastBlock, created }) => ({
            address,
            seenAs: created ? 'created' : 'events',
            lastBlock,
            creation: creations.get(address) ?? null
          }))
        ],
        next: seen.length === limit && last ? `${last.lastBlock}-${last.address}` : null
      })
    );
  });

  // Verifies the contract at the address against an uploaded Foundry or Hardhat artifact; a change, so it takes the token.
  app.post(
    '/api/chains/:id/contracts/:address/verification',
    bodyLimit({ maxSize: MAX_ARTIFACT_BYTES, onError: (c) => c.json({ error: 'The artifact is larger than 10 MB' }, 413) }),
    async (c) => {
      const refused = changeRefused(c);
      if (refused) return refused;
      const chain = chainOf(c);
      if (!chain) return unknownChain(c);
      const address = c.req.param('address').toLowerCase();
      if (!ADDRESS.test(address)) return notAnAddress(c, address);
      let json: unknown;
      try {
        json = await c.req.json();
      } catch {
        return c.json({ error: 'The body is not JSON' }, 400);
      }
      const artifact = parseArtifact(json);
      if (!artifact) {
        return c.json({ error: 'Not a Foundry or Hardhat artifact of a deployable contract (abi and deployed bytecode)' }, 400);
      }
      if ((await chain.code(address)) === '0x') return c.json({ error: `No contract is deployed at ${address}` }, 422);
      const contract = await verifiers.get(chain.chain.id)!.verify(address, [artifact]);
      if (!contract) return c.json({ error: `The deployed code does not match ${artifact.name}` }, 422);
      if (contract.artifact.id === artifact.id) changed(c, `${address} verified as ${artifact.name} (${contract.match}) from an upload`);
      return c.json(contractSummary(contract));
    }
  );
}
