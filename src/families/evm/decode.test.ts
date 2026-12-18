import { encodeAbiParameters, encodeErrorResult, encodeEventTopics, encodeFunctionData, getAddress, parseAbi } from 'viem';
import { describe, expect, it } from 'vitest';
import { decodeCall, decodeLog, decodeRevert } from './decode.ts';

const ABI = parseAbi([
  'struct Share { address account; uint256 amount; }',
  'function split(Share[] shares, string memo)',
  'event Split(uint256 indexed id, address account)',
  'error Closed(uint256 since)'
]);
// Checksummed, as viem returns addresses.
const ACCOUNT = getAddress(`0x${'ab'.repeat(20)}`);

describe('decodeCall', () => {
  it('names the function and its arguments, structs and arrays included, addresses in lowercase', () => {
    const input = encodeFunctionData({ abi: ABI, functionName: 'split', args: [[{ account: ACCOUNT, amount: 5n }], 'rent'] });

    expect(decodeCall(input, ABI)).toEqual({
      name: 'split',
      signature: 'split((address,uint256)[],string)',
      args: [
        { name: 'shares', type: 'tuple[]', value: [{ account: ACCOUNT.toLowerCase(), amount: 5n }] },
        { name: 'memo', type: 'string', value: 'rent' }
      ]
    });
  });

  it('gives nothing for a plain transfer or an unknown function', () => {
    expect(decodeCall('0x', ABI)).toBeNull();
    expect(decodeCall('0xdeadbeef', ABI)).toBeNull();
  });
});

describe('decodeLog', () => {
  it('decodes with the ABI of the emitting contract', () => {
    const topics = encodeEventTopics({ abi: ABI, eventName: 'Split', args: { id: 7n } }) as string[];

    expect(decodeLog(topics, encodeAbiParameters([{ type: 'address' }], [ACCOUNT]), ABI)).toEqual({
      name: 'Split',
      signature: 'Split(uint256,address)',
      args: [
        { name: 'id', type: 'uint256', value: 7n },
        { name: 'account', type: 'address', value: ACCOUNT.toLowerCase() }
      ]
    });
  });

  it('decodes token transfers without an ABI and nothing else', () => {
    const transfer = parseAbi(['event Transfer(address indexed from, address indexed to, uint256 value)']);
    const topics = encodeEventTopics({ abi: transfer, eventName: 'Transfer', args: { from: ACCOUNT, to: ACCOUNT } }) as string[];
    const splitTopics = encodeEventTopics({ abi: ABI, eventName: 'Split', args: { id: 7n } }) as string[];

    expect(decodeLog(topics, encodeAbiParameters([{ type: 'uint256' }], [3n]), null)).toMatchObject({ name: 'Transfer' });
    expect(decodeLog(splitTopics, encodeAbiParameters([{ type: 'address' }], [ACCOUNT]), null)).toBeNull();
  });

  it('gives nothing for a log without topics', () => {
    expect(decodeLog([], '0x', ABI)).toBeNull();
  });
});

describe('decodeRevert', () => {
  it('reads require messages and panics without an ABI', () => {
    const message = encodeErrorResult({ abi: parseAbi(['error Error(string)']), errorName: 'Error', args: ['too late'] });
    const panic = encodeErrorResult({ abi: parseAbi(['error Panic(uint256)']), errorName: 'Panic', args: [0x11n] });

    expect(decodeRevert(message, [])).toMatchObject({ name: 'Error', args: [{ value: 'too late' }] });
    expect(decodeRevert(panic, [])).toMatchObject({
      name: 'Panic',
      args: [{ value: 0x11n }, { name: 'reason', value: 'arithmetic overflow or underflow' }]
    });
  });

  it('reads custom errors from any of the given ABIs', () => {
    const closed = encodeErrorResult({ abi: ABI, errorName: 'Closed', args: [9n] });

    expect(decodeRevert(closed, [[], ABI])).toEqual({ name: 'Closed', signature: 'Closed(uint256)', args: [{ name: 'since', type: 'uint256', value: 9n }] });
    expect(decodeRevert(closed, [])).toBeNull();
    expect(decodeRevert('0x', [ABI])).toBeNull();
    expect(decodeRevert(null, [ABI])).toBeNull();
  });
});
