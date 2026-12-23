import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { keccak256, stringToHex } from 'viem';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { projectRootOf, readSources, sourceLocationOf } from './sources.ts';

const A = 'contract A is B {}\n';
const B = 'abstract contract B {}\n';
const hash = (text: string) => keccak256(stringToHex(text));

const foundryArtifact = (sources: Record<string, string>) => ({
  abi: [],
  deployedBytecode: { object: '0x6080' },
  metadata: {
    settings: { compilationTarget: { 'src/A.sol': 'A' } },
    sources: Object.fromEntries(Object.entries(sources).map(([path, text]) => [path, { keccak256: hash(text), urls: [] }]))
  }
});

describe('sources', () => {
  let root: string;

  beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), 'hearth-sources-'));
  });

  afterEach(() => rm(root, { recursive: true, force: true }));

  it('finds the Foundry project above its artifact directory, else takes the parent', async () => {
    await mkdir(join(root, 'project', 'out'), { recursive: true });
    await writeFile(join(root, 'project', 'foundry.toml'), '');
    expect(await projectRootOf(join(root, 'project', 'out'))).toBe(join(root, 'project'));
    await mkdir(join(root, 'plain', 'out'), { recursive: true });
    expect(await projectRootOf(join(root, 'plain', 'out'))).toBe(join(root, 'plain'));
  });

  it('reads Foundry sources from the project and shows only files unchanged since the build', async () => {
    await mkdir(join(root, 'src'));
    await mkdir(join(root, 'lib', 'b'), { recursive: true });
    await writeFile(join(root, 'src', 'A.sol'), A);
    await writeFile(join(root, 'lib', 'b', 'B.sol'), B);
    const artifact = foundryArtifact({ 'src/A.sol': A, 'lib/b/B.sol': B, 'lib/c/C.sol': 'gone', '../outside.sol': 'x' });
    const location = (await sourceLocationOf(artifact, 'A.sol/A.json', join(root, 'out'), root))!;

    expect(await readSources(location)).toEqual({
      main: 'src/A.sol',
      files: [
        { path: 'lib/b/B.sol', content: B },
        { path: 'src/A.sol', content: A }
      ],
      missing: [
        { path: '../outside.sol', reason: 'outside the project' },
        { path: 'lib/c/C.sol', reason: 'not found' }
      ]
    });

    await writeFile(join(root, 'lib', 'b', 'B.sol'), 'abstract contract B { uint x; }\n');
    expect((await readSources(location)).missing).toContainEqual({ path: 'lib/b/B.sol', reason: 'changed since the build' });
  });

  it('reads Hardhat 3 sources from the build info the artifact names', async () => {
    const artifacts = join(root, 'artifacts');
    await mkdir(join(artifacts, 'build-info'), { recursive: true });
    await writeFile(
      join(artifacts, 'build-info', 'solc-0_8_24-abc.json'),
      JSON.stringify({ input: { sources: { 'project/contracts/A.sol': { content: A }, 'npm/b@1.0.0/B.sol': { content: B } } } })
    );
    const artifact = {
      _format: 'hh3-artifact-1', contractName: 'A', sourceName: 'contracts/A.sol', inputSourceName: 'project/contracts/A.sol',
      buildInfoId: 'solc-0_8_24-abc', abi: [], deployedBytecode: '0x6080'
    };
    const location = (await sourceLocationOf(artifact, 'contracts/A.sol/A.json', artifacts, root))!;

    expect(await readSources(location)).toEqual({
      main: 'project/contracts/A.sol',
      files: [
        { path: 'npm/b@1.0.0/B.sol', content: B },
        { path: 'project/contracts/A.sol', content: A }
      ],
      missing: []
    });
    expect(await sourceLocationOf({ ...artifact, buildInfoId: '../x' }, 'contracts/A.sol/A.json', artifacts, root)).toBeNull();

    const outlived = (await sourceLocationOf({ ...artifact, buildInfoId: 'solc-0_8_24-gone' }, 'contracts/A.sol/A.json', artifacts, root))!;
    expect(await readSources(outlived)).toEqual({
      main: 'project/contracts/A.sol', files: [], missing: [{ path: 'project/contracts/A.sol', reason: 'the build info is gone' }]
    });
  });

  it('reads Hardhat 2 sources from the build info its debug file names, and only inside the artifacts', async () => {
    const artifacts = join(root, 'artifacts');
    await mkdir(join(artifacts, 'contracts', 'A.sol'), { recursive: true });
    await mkdir(join(artifacts, 'build-info'));
    await writeFile(join(artifacts, 'build-info', 'h.json'), JSON.stringify({ input: { sources: { 'contracts/A.sol': { content: A } } } }));
    const artifact = { _format: 'hh-sol-artifact-1', contractName: 'A', sourceName: 'contracts/A.sol', abi: [], deployedBytecode: '0x6080' };
    const debugFile = join(artifacts, 'contracts', 'A.sol', 'A.dbg.json');

    await writeFile(debugFile, JSON.stringify({ buildInfo: '../../build-info/h.json' }));
    const location = (await sourceLocationOf(artifact, 'contracts/A.sol/A.json', artifacts, root))!;
    expect(await readSources(location)).toEqual({ main: 'contracts/A.sol', files: [{ path: 'contracts/A.sol', content: A }], missing: [] });

    await writeFile(debugFile, JSON.stringify({ buildInfo: '../../../../elsewhere.json' }));
    expect(await sourceLocationOf(artifact, 'contracts/A.sol/A.json', artifacts, root)).toBeNull();
  });
});
