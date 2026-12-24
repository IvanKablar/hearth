import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { keccak256, stringToHex } from 'viem';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { ChainAdapter, EvmArtifact } from '../../core/index.ts';
import { MemoryStorage } from '../../storage/memory/memory-storage.ts';
import { ArtifactDirectories, EvmVerifier } from './verifier.ts';

const artifact = (code: string) =>
  JSON.stringify({
    abi: [],
    deployedBytecode: { object: code, linkReferences: {}, immutableReferences: {} },
    metadata: { compiler: { version: '0.8.24' }, settings: { compilationTarget: { 'src/A.sol': 'A' } } }
  });

describe('ArtifactDirectories', () => {
  let root: string;
  let out: string;

  beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), 'hearth-artifacts-'));
    out = join(root, 'out');
    await mkdir(join(out, 'A.sol'), { recursive: true });
    await writeFile(join(out, 'A.sol', 'A.json'), artifact('0x6080'));
  });

  afterEach(() => rm(root, { recursive: true, force: true }));

  it('reads a directory once and again only after a build rewrote it', async () => {
    const storage = new MemoryStorage();
    const directories = new ArtifactDirectories([out], storage);

    expect(await directories.refresh()).toEqual([{ directory: out, artifacts: 1 }]);
    expect(await directories.refresh()).toEqual([]);

    await writeFile(join(out, 'A.sol', 'A.json'), artifact('0x60806040'));

    expect(await directories.refresh()).toEqual([{ directory: out, artifacts: 1 }]);
    expect((await storage.artifacts()).map((a) => a.runtimeCode)).toEqual(['0x6080', '0x60806040']);
  });

  it('notices added files and ignores build info', async () => {
    const directories = new ArtifactDirectories([out], new MemoryStorage());
    await directories.refresh();

    await mkdir(join(out, 'build-info'));
    await writeFile(join(out, 'build-info', 'x.json'), '{}');
    expect(await directories.refresh()).toEqual([]);

    await mkdir(join(out, 'B.sol'));
    await writeFile(join(out, 'B.sol', 'B.json'), artifact('0x6000'));
    expect(await directories.refresh()).toEqual([{ directory: out, artifacts: 2 }]);
  });

  it('gives the sources of an artifact it read, none for others', async () => {
    const text = 'contract A {}\n';
    await mkdir(join(root, 'src'));
    await writeFile(join(root, 'src', 'A.sol'), text);
    await writeFile(join(root, 'foundry.toml'), '');
    const json = JSON.parse(artifact('0x6080')) as { metadata: Record<string, unknown> };
    json.metadata['sources'] = { 'src/A.sol': { keccak256: keccak256(stringToHex(text)) } };
    await writeFile(join(out, 'A.sol', 'A.json'), JSON.stringify(json));
    const storage = new MemoryStorage();
    const directories = new ArtifactDirectories([out], storage);
    await directories.refresh();

    const [stored] = await storage.artifacts();
    expect(await directories.sourcesOf(stored!.id)).toEqual({ main: 'src/A.sol', files: [{ path: 'src/A.sol', content: text }], missing: [] });
    expect(await directories.sourcesOf('src/B.sol:B:000000000000')).toBeNull();
  });

  it('waits for a directory that is missing, e.g. during a clean build', async () => {
    const directories = new ArtifactDirectories([join(root, 'later')], new MemoryStorage());

    expect(await directories.refresh()).toEqual([]);

    await mkdir(join(root, 'later'));
    await writeFile(join(root, 'later', 'A.json'), artifact('0x6080'));
    expect(await directories.refresh()).toEqual([{ directory: join(root, 'later'), artifacts: 1 }]);
  });
});

describe('EvmVerifier', () => {
  const stored = (code: string): EvmArtifact => ({
    id: `src/A.sol:A:${code}`, name: 'A', sourcePath: 'src/A.sol', compiler: '0.8.24', abi: [], runtimeCode: code, maskedRanges: [], storageLayout: null
  });

  it('compares code that matched nothing again only once more artifacts have come in', async () => {
    const adapter = { chain: { id: 'test', family: 'evm', name: 'Test' }, code: async () => '0x6080604052aa' } as unknown as ChainAdapter;
    let compared = 0;
    // Counts how often the verifier looks at an artifact's code.
    const counted = (code: string) => Object.defineProperty(stored(code), 'runtimeCode', { get: () => (compared++, code) });
    const artifacts = [counted('0x6080604052bb')];
    const storage = new MemoryStorage();
    storage.artifacts = async () => [...artifacts];
    const verifier = new EvmVerifier(adapter, storage);

    expect(await verifier.verify('0x1')).toBeNull();
    const once = compared;
    expect(once).toBeGreaterThan(0);
    expect(await verifier.verify('0x1')).toBeNull();
    expect(compared).toBe(once);
    artifacts.push(counted('0x6080604052aa'));
    expect(await verifier.verify('0x1')).toMatchObject({ match: 'full', artifact: { name: 'A' } });
    expect(compared).toBeGreaterThan(once);
  });
});
