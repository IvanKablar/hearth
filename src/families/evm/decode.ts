import {
  decodeErrorResult,
  decodeEventLog,
  decodeFunctionData,
  getAbiItem,
  parseAbi,
  toEventSelector,
  type Abi,
  type AbiEvent,
  type AbiParameter
} from 'viem';

/** A decoded function call, event or error: its name, its signature and the named arguments. */
export interface Decoded {
  readonly name: string;
  readonly signature: string;
  readonly args: readonly { readonly name: string; readonly type: string; readonly value: unknown }[];
}

/** Events every explorer knows without an ABI: token transfers and approvals. */
const KNOWN_EVENTS = parseAbi([
  'event Transfer(address indexed from, address indexed to, uint256 value)',
  'event Approval(address indexed owner, address indexed spender, uint256 value)',
  'event ApprovalForAll(address indexed owner, address indexed operator, bool approved)',
  'event TransferSingle(address indexed operator, address indexed from, address indexed to, uint256 id, uint256 value)',
  'event TransferBatch(address indexed operator, address indexed from, address indexed to, uint256[] ids, uint256[] values)',
  'event OwnershipTransferred(address indexed previousOwner, address indexed newOwner)'
]);

/** ERC-721 indexes the token id; a separate ABI because the topic count differs from ERC-20. */
const ERC721_TRANSFER = parseAbi(['event Transfer(address indexed from, address indexed to, uint256 indexed tokenId)']);

/** What Solidity's `assert`, overflow checks and similar report as `Panic(code)`. */
const PANIC_REASONS: Record<number, string> = {
  0x01: 'assertion failed',
  0x11: 'arithmetic overflow or underflow',
  0x12: 'division or modulo by zero',
  0x21: 'invalid enum value',
  0x22: 'invalid storage byte array',
  0x31: 'pop on an empty array',
  0x32: 'array index out of bounds',
  0x41: 'out of memory',
  0x51: 'call to an uninitialised function'
};

/** The canonical type, with tuples spelled out as `(type,type)`. */
export function typeOf(parameter: AbiParameter): string {
  if (!parameter.type.startsWith('tuple')) return parameter.type;
  const components = 'components' in parameter ? parameter.components : [];
  return `(${components.map(typeOf).join(',')})${parameter.type.slice('tuple'.length)}`;
}

/** E.g. `transfer(address,uint256)`. */
export const signatureOf = (name: string, inputs: readonly AbiParameter[]) => `${name}(${inputs.map(typeOf).join(',')})`;

/** Addresses in lowercase like everywhere else in Hearth, also inside arrays and structs. */
function lowerAddresses(value: unknown): unknown {
  if (typeof value === 'string') return /^0x[0-9a-fA-F]{40}$/.test(value) ? value.toLowerCase() : value;
  if (Array.isArray(value)) return value.map(lowerAddresses);
  if (typeof value === 'object' && value !== null) {
    return Object.fromEntries(Object.entries(value).map(([key, inner]) => [key, lowerAddresses(inner)]));
  }
  return value;
}

/** Values paired with their parameters' names and types; unnamed ones become `arg0`, `arg1`, … */
export function named(inputs: readonly AbiParameter[], values: readonly unknown[]): Decoded['args'] {
  return inputs.map((input, i) => ({ name: input.name || `arg${i}`, type: input.type, value: lowerAddresses(values[i]) }));
}

/** The function a transaction or call invokes, decoded with the contract's ABI. */
export function decodeCall(input: string, abi: readonly unknown[]): Decoded | null {
  if (input.length < 10) return null;
  try {
    const { functionName, args } = decodeFunctionData({ abi: abi as Abi, data: input as `0x${string}` });
    const item = getAbiItem({ abi: abi as Abi, name: functionName, args: args as unknown[] });
    if (!item || item.type !== 'function') return null;
    return { name: functionName, signature: signatureOf(item.name, item.inputs), args: named(item.inputs, args ?? []) };
  } catch {
    return null;
  }
}

function tryEvent(abi: Abi, topics: readonly string[], data: string): Decoded | null {
  try {
    const event = decodeEventLog({ abi, topics: topics as [`0x${string}`], data: data as `0x${string}`, strict: true });
    // By selector, so an overloaded event resolves to the variant that was emitted.
    const item = getAbiItem({ abi, name: topics[0]! });
    if (!item || item.type !== 'event') return null;
    const args = event.args as unknown;
    const values = Array.isArray(args) ? args : item.inputs.map((input) => (args as Record<string, unknown>)[input.name ?? '']);
    return { name: item.name, signature: signatureOf(item.name, item.inputs), args: named(item.inputs, values) };
  } catch {
    return null;
  }
}

/** A log decoded with the emitting contract's ABI, or as a well-known token event. */
export function decodeLog(topics: readonly string[], data: string, abi: readonly unknown[] | null): Decoded | null {
  if (topics.length === 0) return null;
  return (
    (abi ? tryEvent(abi as Abi, topics, data) : null) ??
    tryEvent(KNOWN_EVENTS, topics, data) ??
    tryEvent(ERC721_TRANSFER, topics, data)
  );
}

/**
 * The events of the ABIs and the well-known ones, by their first topic. That topic is a hash of name and types,
 * so it names an event whoever emits it: a proxy's events stand in the ABI of the contract behind it.
 */
export function eventsByTopic(abis: readonly (readonly unknown[])[]): Map<string, AbiEvent> {
  const items: Abi = [...KNOWN_EVENTS, ...(abis.flat() as Abi)];
  return new Map(items.flatMap((item) => (item.type === 'event' && !item.anonymous ? [[toEventSelector(item), item] as const] : [])));
}

/**
 * Why a call reverted: `Error(string)` from `require`/`revert`, `Panic(code)`, or a custom error
 * found in one of the ABIs (the reverting contract's first). Null when the data is empty or unknown.
 */
export function decodeRevert(output: string | null, abis: readonly (readonly unknown[])[]): Decoded | null {
  if (!output || output.length < 10) return null;
  for (const abi of [...abis, []]) {
    try {
      const result = decodeErrorResult({ abi: abi as Abi, data: output as `0x${string}` });
      const item = result.abiItem;
      if (item.type !== 'error') continue;
      const values = (result.args ?? []) as unknown[];
      const decoded: Decoded = { name: item.name, signature: signatureOf(item.name, item.inputs), args: named(item.inputs, values) };
      if (item.name === 'Panic' && typeof values[0] === 'bigint') {
        const reason = PANIC_REASONS[Number(values[0])];
        return reason ? { ...decoded, args: [...decoded.args, { name: 'reason', type: 'string', value: reason }] } : decoded;
      }
      return decoded;
    } catch {
      // Not in this ABI; try the next.
    }
  }
  return null;
}
