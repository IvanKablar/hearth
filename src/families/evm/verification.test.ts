import { describe, expect, it } from 'vitest';
import { matchCode, parseArtifact } from './verification.ts';

const ABI = [{ type: 'function', name: 'f', inputs: [], outputs: [], stateMutability: 'nonpayable' }];

/** Code with an immutable (bytes 5–36), then metadata: a CBOR map of 0x10 bytes and its length 0x0010. */
const IMMUTABLE = '00'.repeat(32);
const code = (immutable: string, metadata = '11') => `0x6080604052${immutable}5b5bfe` + `a2${metadata.repeat(15)}0010`;

const foundry = (object: string, immutables: object = { '7': [{ start: 5, length: 32 }] }) => ({
  abi: ABI,
  bytecode: { object: '0x00', linkReferences: {} },
  deployedBytecode: { object, linkReferences: {}, immutableReferences: immutables },
  metadata: { compiler: { version: '0.8.24+commit.e11b9ed9' }, settings: { compilationTarget: { 'src/Counter.sol': 'Counter' } } }
});

describe('parseArtifact', () => {
  it('reads a Foundry artifact with its immutable ranges', () => {
    const artifact = parseArtifact(foundry(code(IMMUTABLE)));

    expect(artifact).toMatchObject({
      name: 'Counter', sourcePath: 'src/Counter.sol', compiler: '0.8.24+commit.e11b9ed9', abi: ABI, maskedRanges: [{ start: 5, length: 32 }]
    });
    expect(artifact?.id).toMatch(/^src\/Counter\.sol:Counter:[0-9a-f]{12}$/);
  });

  it('reads a Hardhat 3 artifact, the compiler from the build info id', () => {
    const artifact = parseArtifact({
      _format: 'hh3-artifact-1', contractName: 'Counter', sourceName: 'contracts/Counter.sol', abi: ABI,
      bytecode: '0x00', deployedBytecode: code(IMMUTABLE), linkReferences: {}, deployedLinkReferences: {},
      immutableReferences: { '7': [{ start: 5, length: 32 }] }, buildInfoId: 'solc-0_8_24-9a9d0dc5'
    });

    expect(artifact).toMatchObject({ name: 'Counter', sourcePath: 'contracts/Counter.sol', compiler: '0.8.24', maskedRanges: [{ start: 5, length: 32 }] });
  });

  it('reads library link ranges of a Hardhat 2 artifact', () => {
    const artifact = parseArtifact({
      _format: 'hh-sol-artifact-1', contractName: 'Counter', sourceName: 'contracts/Counter.sol', abi: ABI,
      bytecode: '0x00', deployedBytecode: `0x73__$0123456789abcdef0123456789abcdef01$__5b`,
      linkReferences: {}, deployedLinkReferences: { 'contracts/Lib.sol': { Lib: [{ start: 1, length: 20 }] } }
    });

    expect(artifact).toMatchObject({ compiler: null, maskedRanges: [{ start: 1, length: 20 }] });
  });

  it('ignores interfaces, abstract contracts and other JSON', () => {
    expect(parseArtifact(foundry('0x'))).toBeNull();
    expect(parseArtifact({ abi: ABI })).toBeNull();
    expect(parseArtifact({ name: 'package', version: '1.0.0' })).toBeNull();
    expect(parseArtifact('text')).toBeNull();
  });
});

describe('matchCode', () => {
  const artifact = parseArtifact(foundry(code(IMMUTABLE)))!;

  it('matches fully when only the immutables differ', () => {
    expect(matchCode(code('ab'.repeat(32)), artifact)).toBe('full');
  });

  it('matches partially when only the metadata differs', () => {
    expect(matchCode(code('ab'.repeat(32), '22'), artifact)).toBe('partial');
  });

  it('does not match other code, nor an empty account', () => {
    expect(matchCode(code('ab'.repeat(32)).replace('5b5bfe', '5b5b00'), artifact)).toBeNull();
    expect(matchCode(code('ab'.repeat(32)) + '00', artifact)).toBeNull();
    expect(matchCode('0x', artifact)).toBeNull();
  });

  it('does not ignore immutables it was not told about', () => {
    const withoutRanges = parseArtifact(foundry(code(IMMUTABLE), {}))!;

    expect(matchCode(code('ab'.repeat(32)), withoutRanges)).toBeNull();
  });

  it('matches code with a linked library at the placeholder', () => {
    const linked = parseArtifact({
      _format: 'hh-sol-artifact-1', contractName: 'Counter', sourceName: 'contracts/Counter.sol', abi: ABI,
      bytecode: '0x00', deployedBytecode: `0x73__$0123456789abcdef0123456789abcdef01$__5b`,
      linkReferences: {}, deployedLinkReferences: { 'contracts/Lib.sol': { Lib: [{ start: 1, length: 20 }] } }
    })!;

    expect(matchCode(`0x73${'12'.repeat(20)}5b`, linked)).toBe('full');
  });

  it('matches a library, whose code carries its own address', () => {
    const library = parseArtifact(foundry(`0x73${'00'.repeat(20)}30146080604052` + `a2${'11'.repeat(15)}0010`, {}))!;
    const deployed = `0x73${'ab'.repeat(20)}30146080604052` + `a2${'11'.repeat(15)}0010`;

    expect(matchCode(deployed, library)).toBe('full');
    expect(matchCode(deployed.replace('6080604052', '6080604053'), library)).toBeNull();
  });

  it('does not skip the first bytes of code that is no library', () => {
    const contract = parseArtifact(foundry(`0x73${'00'.repeat(20)}5b6080604052`, {}))!;

    expect(matchCode(`0x73${'ab'.repeat(20)}5b6080604052`, contract)).toBeNull();
  });
});
