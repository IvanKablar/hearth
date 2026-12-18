import { hexToString, keccak256, pad, toHex } from 'viem';
import type { StorageEntry, StorageLayout } from '../../core/index.ts';

/** A state variable as read now; struct members nested. */
export interface StorageVariable {
  readonly label: string;
  /** The type as solc names it, e.g. `uint256`, `struct Counter.State`. */
  readonly type: string;
  /** Absolute slot as a decimal string. */
  readonly slot: string;
  /** Byte offset inside the slot, counted from the right. */
  readonly offset: number;
  /** The decoded value; null where none is shown (structs, mappings, arrays). */
  readonly value: string | boolean | null;
  /** What is shown instead of a value, or what was left out. */
  readonly note: string | null;
  readonly members?: readonly StorageVariable[];
}

/** Long strings and byte arrays are read up to this many slots (1 KB). */
const MAX_BYTES_SLOTS = 32;

/** `size` bytes at `offset`, counted from the right of a 32-byte word, as hex without `0x`. */
function bytesAt(word: string, offset: number, size: number): string {
  const hex = word.replace(/^0x/, '').padStart(64, '0');
  return hex.slice(64 - 2 * (offset + size), 64 - 2 * offset);
}

/** A value type by its solc label. */
export function decodeValue(label: string, hex: string): string | boolean {
  if (label === 'bool') return BigInt(`0x${hex || '0'}`) !== 0n;
  if (label === 'address' || label === 'address payable' || label.startsWith('contract ')) return `0x${hex.slice(-40)}`.toLowerCase();
  if (/^uint\d*$/.test(label) || label.startsWith('enum ')) return BigInt(`0x${hex || '0'}`).toString();
  const signed = label.match(/^int(\d*)$/);
  if (signed) {
    const bits = BigInt(hex.length * 4);
    const value = BigInt(`0x${hex || '0'}`);
    return (value >= 1n << (bits - 1n) ? value - (1n << bits) : value).toString();
  }
  return `0x${hex}`;
}

/**
 * Reads the state variables of a contract by its storage layout: values packed into slots, strings and
 * byte arrays (long ones from their data slots), structs member by member. Mappings cannot be listed and
 * dynamic arrays show their length only. `read` gets the word of a slot; each slot is read once.
 */
export async function readStorage(layout: StorageLayout, read: (slot: bigint) => Promise<string>): Promise<StorageVariable[]> {
  const words = new Map<bigint, Promise<string>>();
  const word = (slot: bigint) => {
    if (!words.has(slot)) words.set(slot, read(slot));
    return words.get(slot)!;
  };

  const bytesValue = async (label: string, slot: bigint): Promise<Pick<StorageVariable, 'value' | 'note'>> => {
    const head = await word(slot);
    const last = Number.parseInt(head.slice(-2), 16);
    let data: string;
    let note: string | null = null;
    if ((last & 1) === 0) {
      // Up to 31 bytes sit in the slot itself, the length times two in its last byte.
      data = head.replace(/^0x/, '').padStart(64, '0').slice(0, last);
    } else {
      // Longer ones: length times two plus one in the slot, the data from keccak256(slot) on.
      const length = Number((BigInt(head) - 1n) / 2n);
      const shown = Math.min(length, MAX_BYTES_SLOTS * 32);
      const start = BigInt(keccak256(pad(toHex(slot), { size: 32 })));
      const slots = Math.ceil(shown / 32);
      const parts = await Promise.all(Array.from({ length: slots }, (_, i) => word(start + BigInt(i))));
      data = parts.map((part) => part.replace(/^0x/, '').padStart(64, '0')).join('').slice(0, 2 * shown);
      if (shown < length) note = `${length} bytes, the first ${shown} shown`;
    }
    return { value: label === 'string' ? hexToString(`0x${data}`) : `0x${data}`, note };
  };

  const visit = async (entry: StorageEntry, base: bigint): Promise<StorageVariable> => {
    const type = layout.types[entry.type];
    const slot = base + BigInt(entry.slot);
    const common = { label: entry.label, type: type?.label ?? entry.type, slot: slot.toString(), offset: entry.offset };
    if (!type) return { ...common, value: null, note: 'type not in the layout' };
    if (type.encoding === 'mapping') return { ...common, value: null, note: 'mapping: its entries cannot be listed' };
    if (type.encoding === 'dynamic_array') return { ...common, value: null, note: `${BigInt(await word(slot))} items, not listed` };
    if (type.encoding === 'bytes') return { ...common, ...(await bytesValue(type.label, slot)) };
    if (type.members) {
      return { ...common, value: null, note: null, members: await Promise.all(type.members.map((member) => visit(member, slot))) };
    }
    if (type.base || Number(type.numberOfBytes) > 32) return { ...common, value: null, note: 'fixed-size array, not listed' };
    const size = Number(type.numberOfBytes);
    return { ...common, value: decodeValue(type.label, bytesAt(await word(slot), entry.offset, size)), note: null };
  };

  return Promise.all(layout.storage.map((entry) => visit(entry, 0n)));
}
