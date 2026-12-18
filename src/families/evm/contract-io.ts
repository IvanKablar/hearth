import { decodeFunctionResult, encodeFunctionData, type Abi, type AbiFunction, type AbiParameter } from 'viem';
import { named, signatureOf, typeOf, type Decoded } from './decode.ts';

/** A function of a contract as the UI lists it. */
export interface ContractFunction {
  readonly name: string;
  /** E.g. `balanceOf(address)`; tells overloaded functions apart. */
  readonly signature: string;
  readonly stateMutability: AbiFunction['stateMutability'];
  readonly inputs: readonly { readonly name: string; readonly type: string }[];
  readonly outputs: readonly { readonly name: string; readonly type: string }[];
}

/** An argument does not fit its type, or the function does not exist; the message says which. */
export class ArgumentError extends Error {}

const functionsOf = (abi: readonly unknown[]) =>
  (abi as Abi).filter((item): item is AbiFunction => item.type === 'function');

const describe = (fn: AbiFunction): ContractFunction => ({
  name: fn.name,
  signature: signatureOf(fn.name, fn.inputs),
  stateMutability: fn.stateMutability,
  inputs: fn.inputs.map((input, i) => ({ name: input.name || `arg${i}`, type: typeOf(input) })),
  outputs: fn.outputs.map((output, i) => ({ name: output.name || `out${i}`, type: typeOf(output) }))
});

/** The functions of an ABI: those that only read (`view`, `pure`) and those that change state. */
export function contractFunctions(abi: readonly unknown[]): { reads: ContractFunction[]; writes: ContractFunction[] } {
  const all = functionsOf(abi)
    .map(describe)
    .sort((a, b) => a.signature.localeCompare(b.signature));
  const reads = (fn: ContractFunction) => fn.stateMutability === 'view' || fn.stateMutability === 'pure';
  return { reads: all.filter(reads), writes: all.filter((fn) => !reads(fn)) };
}

/** The function with this signature, e.g. `balanceOf(address)`. */
export function findFunction(abi: readonly unknown[], signature: string): AbiFunction | null {
  return functionsOf(abi).find((fn) => signatureOf(fn.name, fn.inputs) === signature) ?? null;
}

/** Text typed into a form, or JSON for arrays and structs, turned into the value viem encodes. */
function parse(parameter: AbiParameter, raw: unknown, label: string): unknown {
  const { type } = parameter;
  const fail = (what: string) => new ArgumentError(`${label}: ${what}`);
  const structured = (value: unknown) => {
    if (typeof value !== 'string') return value;
    try {
      return JSON.parse(value) as unknown;
    } catch {
      throw fail(`expected JSON for ${typeOf(parameter)}`);
    }
  };

  const array = type.match(/^(.*)\[(\d*)\]$/);
  if (array) {
    const items = structured(raw);
    if (!Array.isArray(items)) throw fail(`expected a list for ${typeOf(parameter)}`);
    if (array[2] && items.length !== Number(array[2])) throw fail(`expected ${array[2]} items, got ${items.length}`);
    const item = { ...parameter, type: array[1]! } as AbiParameter;
    return items.map((value, i) => parse(item, value, `${label}[${i}]`));
  }
  if (type === 'tuple') {
    const components = 'components' in parameter ? parameter.components : [];
    const value = structured(raw);
    if (typeof value !== 'object' || value === null) throw fail(`expected an object or list for ${typeOf(parameter)}`);
    const byName = !Array.isArray(value);
    const values = components.map((component, i) => {
      const inner = byName ? (value as Record<string, unknown>)[component.name ?? ''] : (value as unknown[])[i];
      return parse(component, inner, `${label}.${component.name || i}`);
    });
    // viem takes a struct as an object when all its fields have names.
    return components.every((c) => c.name) ? Object.fromEntries(components.map((c, i) => [c.name, values[i]])) : values;
  }

  const text = typeof raw === 'string' ? raw.trim() : raw;
  if (type === 'address') {
    if (typeof text !== 'string' || !/^0x[0-9a-fA-F]{40}$/.test(text)) throw fail('expected an address (0x and 40 hex digits)');
    return text.toLowerCase();
  }
  if (type === 'bool') {
    if (text === true || text === 'true' || text === '1') return true;
    if (text === false || text === 'false' || text === '0') return false;
    throw fail('expected true or false');
  }
  if (/^u?int\d*$/.test(type)) {
    if (typeof text === 'number' && Number.isSafeInteger(text)) return BigInt(text);
    // BigInt reads 0x hex but not with a sign in front.
    if (typeof text === 'string' && /^-?(\d+|0x[0-9a-fA-F]+)$/.test(text)) return text.startsWith('-') ? -BigInt(text.slice(1)) : BigInt(text);
    throw fail('expected a whole number (decimal or 0x hex)');
  }
  if (/^bytes\d*$/.test(type)) {
    if (typeof text !== 'string' || !/^0x([0-9a-fA-F]{2})*$/.test(text)) throw fail('expected hex bytes starting with 0x');
    return text;
  }
  if (type === 'string') {
    if (typeof raw !== 'string') throw fail('expected text');
    return raw;
  }
  throw fail(`type ${type} is not supported`);
}

/** Call data for the function with this signature, from arguments as typed into a form. */
export function encodeCall(abi: readonly unknown[], signature: string, args: readonly unknown[]): { fn: AbiFunction; data: string } {
  const fn = findFunction(abi, signature);
  if (!fn) throw new ArgumentError(`The contract has no function ${signature}`);
  if (args.length !== fn.inputs.length) {
    throw new ArgumentError(`${signature} takes ${fn.inputs.length} arguments, got ${args.length}`);
  }
  const values = fn.inputs.map((input, i) => parse(input, args[i], input.name || `argument ${i + 1}`));
  try {
    return { fn, data: encodeFunctionData({ abi: [fn], functionName: fn.name, args: values }) };
  } catch (error) {
    // viem's first line names the value that does not fit, e.g. a number too large for uint8.
    const message = error instanceof Error ? ((error as { shortMessage?: string }).shortMessage ?? error.message) : String(error);
    throw new ArgumentError(message.split('\n')[0]!);
  }
}

/** The values a function returned, with the names and types of its outputs. */
export function decodeResult(fn: AbiFunction, output: string): Decoded['args'] {
  const result = decodeFunctionResult({ abi: [fn], functionName: fn.name, data: output as `0x${string}` }) as unknown;
  const values = fn.outputs.length === 1 ? [result] : (result as unknown[]);
  // Unnamed outputs get the same names the function list shows.
  return named(fn.outputs.map((output, i) => ({ ...output, name: output.name || `out${i}` })), values);
}
