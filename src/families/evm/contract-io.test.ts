import { decodeFunctionData, encodeAbiParameters, getAddress, parseAbi } from 'viem';
import { describe, expect, it } from 'vitest';
import { ArgumentError, contractFunctions, decodeResult, encodeCall, findFunction } from './contract-io.ts';

const ABI = parseAbi([
  'struct Share { address account; uint96 amount; }',
  'function preview(uint8 kind, int256 delta, bool strict, bytes32 id, string note) view returns (uint256 total, bool ok)',
  'function assign(Share[] shares, address[2] owners) returns (bool)',
  'function set(uint256 value)',
  'function set(address owner)',
  'function pay() payable'
]);

const decode = (data: string) => decodeFunctionData({ abi: ABI, data: data as `0x${string}` });

describe('contractFunctions', () => {
  it('splits reading from writing functions and spells out tuples', () => {
    const { reads, writes } = contractFunctions(ABI);

    expect(reads.map((fn) => fn.signature)).toEqual(['preview(uint8,int256,bool,bytes32,string)']);
    expect(writes.map((fn) => fn.signature)).toEqual([
      'assign((address,uint96)[],address[2])',
      'pay()',
      'set(address)',
      'set(uint256)'
    ]);
    expect(reads[0]!.outputs).toEqual([{ name: 'total', type: 'uint256' }, { name: 'ok', type: 'bool' }]);
    expect(writes.find((fn) => fn.name === 'pay')!.stateMutability).toBe('payable');
  });
});

describe('encodeCall', () => {
  it('turns typed text into the values of every simple type', () => {
    const id = `0x${'ab'.repeat(32)}`;
    const { data } = encodeCall(ABI, 'preview(uint8,int256,bool,bytes32,string)', [' 7 ', '-0x10', 'true', id, ' kept as typed ']);

    expect(decode(data).args).toEqual([7, -16n, true, id, ' kept as typed ']);
  });

  it('reads arrays and structs from JSON, by name or by position', () => {
    const alice = `0x${'a'.repeat(40)}`;
    const bob = `0x${'b'.repeat(40)}`;
    const shares = JSON.stringify([{ account: alice, amount: '5' }, [bob, 6]]);

    const { data } = encodeCall(ABI, 'assign((address,uint96)[],address[2])', [shares, [alice, bob]]);

    // viem returns addresses with checksum capitals.
    const [a, b] = [getAddress(alice), getAddress(bob)];
    expect(decode(data).args).toEqual([
      [{ account: a, amount: 5n }, { account: b, amount: 6n }],
      [a, b]
    ]);
  });

  it('picks the overload by its signature', () => {
    expect(decode(encodeCall(ABI, 'set(uint256)', ['1']).data).args).toEqual([1n]);
    expect(findFunction(ABI, 'set(address)')!.inputs[0]!.type).toBe('address');
  });

  it('names the argument that does not fit', () => {
    const fails = (signature: string, args: unknown[]) => {
      try {
        encodeCall(ABI, signature, args);
      } catch (error) {
        expect(error).toBeInstanceOf(ArgumentError);
        return (error as Error).message;
      }
      throw new Error('no error');
    };

    expect(fails('set(uint256)', ['1.5'])).toBe('value: expected a whole number (decimal or 0x hex)');
    expect(fails('set(address)', ['0x12'])).toBe('owner: expected an address (0x and 40 hex digits)');
    expect(fails('assign((address,uint96)[],address[2])', ['[]', '[1]'])).toBe('owners: expected 2 items, got 1');
    expect(fails('assign((address,uint96)[],address[2])', ['not json', '[]'])).toBe('shares: expected JSON for (address,uint96)[]');
    expect(fails('preview(uint8,int256,bool,bytes32,string)', ['300', '0', 'yes', '0x', ''])).toBe('strict: expected true or false');
    expect(fails('preview(uint8,int256,bool,bytes32,string)', ['300', '0', 'true', `0x${'00'.repeat(32)}`, ''])).toMatch(/300/);
    expect(fails('set(uint256)', [])).toBe('set(uint256) takes 1 arguments, got 0');
    expect(fails('burn()', [])).toBe('The contract has no function burn()');
  });
});

describe('decodeResult', () => {
  it('names every output, also the unnamed ones', () => {
    const preview = findFunction(ABI, 'preview(uint8,int256,bool,bytes32,string)')!;
    const output = encodeAbiParameters(preview.outputs, [12n, true]);

    expect(decodeResult(preview, output)).toEqual([
      { name: 'total', type: 'uint256', value: 12n },
      { name: 'ok', type: 'bool', value: true }
    ]);
    const shares = findFunction(ABI, 'assign((address,uint96)[],address[2])')!;
    expect(decodeResult(shares, encodeAbiParameters(shares.outputs, [false]))).toEqual([{ name: 'out0', type: 'bool', value: false }]);
  });
});
