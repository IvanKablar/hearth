import { keccak256, pad, stringToHex, toHex } from 'viem';
import { describe, expect, it } from 'vitest';
import type { StorageLayout } from '../../core/index.ts';
import { decodeValue, readStorage } from './storage-layout.ts';

const OWNER = 'ab'.repeat(20);
const word = (hex: string) => `0x${hex.padStart(64, '0')}`;

// The layout solc gives HearthTestStore (test/fixtures), shortened.
const LAYOUT: StorageLayout = {
  storage: [
    { label: 'small', slot: '0', offset: 0, type: 't_uint8' },
    { label: 'flag', slot: '0', offset: 1, type: 't_bool' },
    { label: 'owner', slot: '0', offset: 2, type: 't_address' },
    { label: 'mode', slot: '0', offset: 22, type: 't_enum' },
    { label: 'delta', slot: '0', offset: 23, type: 't_int16' },
    { label: 'tag', slot: '0', offset: 25, type: 't_bytes4' },
    { label: 'shortText', slot: '1', offset: 0, type: 't_string_storage' },
    { label: 'longText', slot: '2', offset: 0, type: 't_string_storage' },
    { label: 'span', slot: '3', offset: 0, type: 't_struct' },
    { label: 'list', slot: '5', offset: 0, type: 't_array_dyn' },
    { label: 'points', slot: '6', offset: 0, type: 't_mapping' }
  ],
  types: {
    t_uint8: { encoding: 'inplace', label: 'uint8', numberOfBytes: '1' },
    t_uint64: { encoding: 'inplace', label: 'uint64', numberOfBytes: '8' },
    t_bool: { encoding: 'inplace', label: 'bool', numberOfBytes: '1' },
    t_address: { encoding: 'inplace', label: 'address', numberOfBytes: '20' },
    t_enum: { encoding: 'inplace', label: 'enum HearthTestStore.Mode', numberOfBytes: '1' },
    t_int16: { encoding: 'inplace', label: 'int16', numberOfBytes: '2' },
    t_bytes4: { encoding: 'inplace', label: 'bytes4', numberOfBytes: '4' },
    t_string_storage: { encoding: 'bytes', label: 'string', numberOfBytes: '32' },
    t_struct: {
      encoding: 'inplace', label: 'struct HearthTestStore.Span', numberOfBytes: '64',
      members: [
        { label: 'start', slot: '0', offset: 0, type: 't_uint64' },
        { label: 'end', slot: '0', offset: 8, type: 't_uint64' },
        { label: 'keeper', slot: '1', offset: 0, type: 't_address' }
      ]
    },
    t_array_dyn: { encoding: 'dynamic_array', label: 'uint256[]', numberOfBytes: '32', base: 't_uint256' },
    t_mapping: { encoding: 'mapping', label: 'mapping(address => uint256)', numberOfBytes: '32' }
  }
};

describe('readStorage', () => {
  it('decodes packed values, strings, structs and says what it cannot list', async () => {
    const long = 'a text longer than thirty-one bytes, so it lives in slots of its own';
    const longHex = stringToHex(long).slice(2).padEnd(Math.ceil(long.length / 32) * 64, '0');
    const longStart = BigInt(keccak256(pad(toHex(2n), { size: 32 })));
    const words = new Map<bigint, string>([
      // tag | delta | mode | owner | flag | small, from the left.
      [0n, word(`deadbeef${'fffd'}01${OWNER}0107`)],
      [1n, `0x${stringToHex('short').slice(2).padEnd(62, '0')}0a`],
      [2n, word(toHex(BigInt(long.length * 2 + 1)).slice(2))],
      [longStart, `0x${longHex.slice(0, 64)}`],
      [longStart + 1n, `0x${longHex.slice(64, 128)}`],
      [longStart + 2n, `0x${longHex.slice(128, 192)}`],
      [3n, word(`${'0000000000000002'}${'0000000000000001'}`)],
      [4n, word(OWNER)],
      [5n, word('2')]
    ]);
    const read: bigint[] = [];

    const variables = await readStorage(LAYOUT, async (slot) => {
      read.push(slot);
      return words.get(slot) ?? word('0');
    });

    const values = Object.fromEntries(variables.map((v) => [v.label, v.value ?? v.note]));
    expect(values).toEqual({
      small: '7', flag: true, owner: `0x${OWNER}`, mode: '1', delta: '-3', tag: '0xdeadbeef', shortText: 'short', longText: long,
      span: null, list: '2 items, not listed', points: 'mapping: its entries cannot be listed'
    });
    expect(variables.find((v) => v.label === 'span')!.members!.map((m) => [m.label, m.value, m.slot])).toEqual([
      ['start', '1', '3'], ['end', '2', '3'], ['keeper', `0x${OWNER}`, '4']
    ]);
    // Slot 0 holds six variables but is read once; the mapping's slot is never read.
    expect(read.filter((slot) => slot === 0n)).toHaveLength(1);
    expect(read).not.toContain(6n);
  });
});

describe('decodeValue', () => {
  it('reads signed integers in two’s complement and contracts as addresses', () => {
    expect(decodeValue('int8', 'ff')).toBe('-1');
    expect(decodeValue('int8', '7f')).toBe('127');
    expect(decodeValue('contract Token', OWNER)).toBe(`0x${OWNER}`);
    expect(decodeValue('bytes2', 'beef')).toBe('0xbeef');
  });
});
