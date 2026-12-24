import { type Context } from 'hono';
import type { DevTransaction } from '../core/index.ts';
import { type AbiFunction } from 'viem';
import { secureHeaders } from 'hono/secure-headers';
import { getConnInfo } from '@hono/node-server/conninfo';
import type { ContractPosition, EvmCallFrame, EvmVerifiedContract, LogPosition, TransactionPosition, TransferPosition } from '../core/index.ts';

/** Helpers and limits of the HTTP API that need no state. */

export const ADDRESS = /^0x[0-9a-f]{40}$/;
export const HASH = /^0x[0-9a-f]{64}$/;
export const NUMBER = /^\d+$/;

/** Arguments of a contract call; generous for arrays and long strings, small enough to refuse floods. */
export const MAX_CALL_BYTES = 256 * 1024;

/** Artifacts are a few hundred kilobytes; ten megabytes leave room for large contracts. */
export const MAX_ARTIFACT_BYTES = 10 * 1024 * 1024;
/** Every other request body: calls, test runs, dev controls. */
export const MAX_BODY_BYTES = 1024 * 1024;

/** Blocks mined per request. Anvil keeps the state of recent blocks in memory; thousands at once can exhaust it. */
export const MAX_MINED_BLOCKS = 20;

/** See `AppDeps.traceGas`: about 250 000 steps for typical code, a million at most. */
export const TRACE_GAS = 1_000_000n;

/** Opcode traces waiting at most; they run one after the other. */
export const MAX_WAITING_TRACES = 4;

/** Methods that change something; Hearth takes them only as JSON and only from its own page. */
export const CHANGING = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);

export const READ_ONLY = 'Changes are off: this Hearth runs read-only';

/** Addresses of this machine as a connection reports them. */
export const LOOPBACK = new Set(['127.0.0.1', '::1', '::ffff:127.0.0.1']);

/**
 * The address a request came from. Behind a proxy on this machine (e.g. nginx for HTTPS) the one the proxy names in
 * `X-Forwarded-For`, its last entry; from anywhere else that header could be made up, so it counts only from loopback.
 */
export function clientOf(c: Context): string {
  let address = '';
  try {
    address = getConnInfo(c).remote.address ?? '';
  } catch {
    // Not served by Node, e.g. in tests.
  }
  const forwarded = c.req.header('x-forwarded-for')?.split(',').at(-1)?.trim();
  if (forwarded && LOOPBACK.has(address)) return forwarded.replace(/[^0-9a-fA-F.:]/g, '?').slice(0, 45);
  return address || 'an unknown address';
}

/**
 * Who sent a request, as far as Hearth can tell: the user name given at the login, which may be any name and so marks
 * a person without accounts, and the address the request came from. Never the password.
 */
export function senderOf(c: Context): string {
  const address = clientOf(c);
  const auth = c.req.header('authorization');
  const user = auth?.startsWith('Basic ') ? Buffer.from(auth.slice(6), 'base64').toString('utf8').split(':')[0] : '';
  // Control characters could fake further lines in the log.
  const name = user.replace(/\p{C}/gu, '?').slice(0, 40);
  return name ? `${name} at ${address}` : address;
}

/** Whether an `Origin` header names the host the request went to. */
export function sameHost(origin: string, host: string | undefined): boolean {
  try {
    return new URL(origin).host === host?.toLowerCase();
  } catch {
    return false;
  }
}

/**
 * The page's rules for the browser. Scripts, styles, fonts and requests only from Hearth itself; no framing by other pages
 * (the control panel must not be clicked through a disguise). No HSTS: it would bind every port of the host to HTTPS,
 * other services on the same machine included.
 */
export const SECURE_HEADERS = secureHeaders({
  contentSecurityPolicy: {
    defaultSrc: ["'self'"],
    scriptSrc: ["'self'"],
    styleSrc: ["'self'"],
    imgSrc: ["'self'", 'data:'],
    fontSrc: ["'self'"],
    connectSrc: ["'self'"],
    objectSrc: ["'none'"],
    baseUri: ["'self'"],
    formAction: ["'self'"],
    frameAncestors: ["'none'"]
  },
  strictTransportSecurity: false,
  xFrameOptions: 'DENY',
  // Nothing on the page needs them.
  permissionsPolicy: { camera: false, microphone: false, geolocation: false, payment: false, usb: false }
});

/** The end of the year 9999; later dates cannot be shown. */
export const MAX_TIMESTAMP = 253402300799;

/** JSON has no bigint; numbers such as block numbers and wei amounts travel as decimal strings. */
export function plain(data: unknown): unknown {
  return JSON.parse(JSON.stringify(data, (_key, value: unknown) => (typeof value === 'bigint' ? value.toString() : value)));
}

export function limitOf(c: Context, fallback: number): number {
  return Math.min(Math.max(Number(c.req.query('limit') ?? fallback) || fallback, 1), 100);
}

/** `before=<block>-<index>`: where the previous page of transactions ended. */
export function transactionPosition(value: string | undefined): TransactionPosition | undefined {
  const match = value?.match(/^(\d+)-(\d+)$/);
  return match ? { blockNumber: BigInt(match[1]), index: Number(match[2]) } : undefined;
}

/** `before=<block>-<log>`: where the previous page of logs ended. */
export function logPosition(value: string | undefined): LogPosition | undefined {
  const match = value?.match(/^(\d+)-(\d+)$/);
  return match ? { blockNumber: BigInt(match[1]), index: Number(match[2]) } : undefined;
}

/** `before=<block>-<log>-<batch>`: where the previous page of token transfers ended. */
export function transferPosition(value: string | undefined): TransferPosition | undefined {
  const match = value?.match(/^(\d+)-(\d+)-(\d+)$/);
  return match ? { blockNumber: BigInt(match[1]), logIndex: Number(match[2]), batchIndex: Number(match[3]) } : undefined;
}

/** `<block>-<address>` of the last contract of the previous page. */
export function contractPosition(value: string | undefined): ContractPosition | undefined {
  const match = value?.match(/^(\d+)-(0x[0-9a-f]{40})$/);
  return match ? { lastBlock: BigInt(match[1]), address: match[2] } : undefined;
}

/**
 * What the API tells about a verified contract; the ABI stays on the server. The version is the code's hash from
 * the artifact id: two builds of a contract with the same name differ in it.
 */
export function contractSummary(contract: EvmVerifiedContract | null) {
  if (!contract) return null;
  const { artifact } = contract;
  return {
    address: contract.address,
    match: contract.match,
    name: artifact.name,
    sourcePath: artifact.sourcePath,
    compiler: artifact.compiler,
    version: artifact.id.split(':').at(-1) ?? ''
  };
}

/** The JSON body, or undefined when it is none. */
export async function jsonBody(c: Context): Promise<unknown> {
  try {
    return await c.req.json();
  } catch {
    return undefined;
  }
}

/** `{ signature, args }` as a form sends it, or null when the body has another shape. */
export function callBody(body: unknown): { signature: string; args: unknown[] } | null {
  const { signature, args } = (body ?? {}) as { signature?: unknown; args?: unknown };
  return typeof signature === 'string' && Array.isArray(args) ? { signature, args } : null;
}

/** A checked call of a writing function, ready to run or to send. */
export interface WritingCall {
  readonly abi: readonly unknown[];
  readonly fn: AbiFunction;
  readonly transaction: DevTransaction;
}

export const reads = (mutability: string) => mutability === 'view' || mutability === 'pure';

export function addressesIn(frame: EvmCallFrame): string[] {
  return [...(frame.to ? [frame.to] : []), ...frame.calls.flatMap(addressesIn)];
}
