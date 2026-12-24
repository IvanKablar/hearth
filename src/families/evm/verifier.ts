import { createHash } from 'node:crypto';
import { readdir, readFile, stat } from 'node:fs/promises';
import { basename, join } from 'node:path';
import type { BlockHeader, ChainAdapter, EvmArtifact, EvmSources, EvmVerifiedContract, Storage, StorageLayout } from '../../core/index.ts';
import { SourceLines } from './source-lines.ts';
import { projectRootOf, readSourceMap, readSources, sourceLocationOf, type SourceLocation } from './sources.ts';
import { matchCode, parseArtifact, storageLayoutOf } from './verification.ts';

/**
 * Reads all Foundry or Hardhat artifacts below a directory (`out/` or `artifacts/`), with where the sources
 * of each lie, by artifact id. Debug files and Hardhat's build info are skipped; so is every file that is no artifact.
 */
export async function readArtifactDirectory(directory: string): Promise<{ artifacts: EvmArtifact[]; sources: Map<string, SourceLocation> }> {
  const files = await artifactFiles(directory);
  const artifacts: EvmArtifact[] = [];
  const sources = new Map<string, SourceLocation>();
  const layouts = new HardhatLayouts(directory);
  const root = await projectRootOf(directory);
  for (const file of files) {
    try {
      const json = JSON.parse(await readFile(join(directory, file), 'utf8')) as Record<string, unknown>;
      const artifact = parseArtifact(json, basename(file, '.json'));
      if (!artifact) continue;
      artifacts.push(artifact.storageLayout ? artifact : { ...artifact, storageLayout: await layouts.of(json) });
      const location = await sourceLocationOf(json, file, directory, root);
      if (location) sources.set(artifact.id, location);
    } catch {
      // Not JSON or not an artifact.
    }
  }
  return { artifacts, sources };
}

/**
 * Storage layouts from Hardhat 3's build info (`build-info/<id>.output.json`), where Hardhat keeps them
 * when the build asked for them. Each output is read once; outputs without layouts are not parsed at all.
 */
class HardhatLayouts {
  private readonly directory: string;
  private readonly outputs = new Map<string, Promise<Record<string, Record<string, { storageLayout?: unknown }>> | null>>();

  constructor(directory: string) {
    this.directory = directory;
  }

  async of(artifact: Record<string, unknown>): Promise<StorageLayout | null> {
    const { buildInfoId, inputSourceName, contractName } = artifact;
    if (typeof buildInfoId !== 'string' || typeof inputSourceName !== 'string' || typeof contractName !== 'string') return null;
    if (!/^[\w.-]+$/.test(buildInfoId)) return null;
    if (!this.outputs.has(buildInfoId)) this.outputs.set(buildInfoId, this.read(buildInfoId));
    const contracts = await this.outputs.get(buildInfoId)!;
    return storageLayoutOf(contracts?.[inputSourceName]?.[contractName]?.storageLayout);
  }

  private async read(id: string) {
    try {
      const text = await readFile(join(this.directory, 'build-info', `${id}.output.json`), 'utf8');
      // Outputs can be many megabytes; one without any layout is not worth parsing.
      if (!text.includes('"storageLayout"')) return null;
      const json = JSON.parse(text) as { output?: { contracts?: unknown } };
      return (json.output?.contracts ?? null) as Record<string, Record<string, { storageLayout?: unknown }>> | null;
    } catch {
      return null;
    }
  }
}

async function artifactFiles(directory: string): Promise<string[]> {
  return (await readdir(directory, { recursive: true }))
    .filter((file) => file.endsWith('.json') && !file.endsWith('.dbg.json'))
    .filter((file) => !/(^|\/)(build-info|cache)\//.test(file))
    .sort();
}

/**
 * The artifact directories of Foundry or Hardhat projects. A new build rewrites them,
 * e.g. before a dev chain is deployed afresh, so they are read again when they change.
 */
export class ArtifactDirectories {
  private readonly directories: readonly string[];
  private readonly storage: Storage;
  private readonly fingerprints = new Map<string, string>();
  /** Where the sources of each artifact lie, by directory and artifact id, as of the directory's last read. */
  private readonly sources = new Map<string, Map<string, SourceLocation>>();
  /** Source lines by artifact id; Hardhat's compiler output is megabytes, so it is read once per build. */
  private readonly lines = new Map<string, Promise<SourceLines | null>>();

  constructor(directories: readonly string[], storage: Storage) {
    this.directories = directories;
    this.storage = storage;
  }

  /**
   * Reads every directory whose files were added, removed or rewritten since the last call and
   * stores its artifacts. Checking costs only a file listing. Returns the directories read with
   * the number of artifacts found; empty when nothing changed.
   */
  async refresh(): Promise<{ directory: string; artifacts: number }[]> {
    const read: { directory: string; artifacts: number }[] = [];
    for (const directory of this.directories) {
      let fingerprint: string;
      try {
        fingerprint = await fingerprintOf(directory);
      } catch {
        // Missing for the moment, e.g. while a clean build recreates it; the next call looks again.
        continue;
      }
      if (fingerprint === this.fingerprints.get(directory)) continue;
      const { artifacts, sources } = await readArtifactDirectory(directory);
      await this.storage.saveArtifacts(artifacts);
      this.sources.set(directory, sources);
      this.lines.clear();
      this.fingerprints.set(directory, fingerprint);
      read.push({ directory, artifacts: artifacts.length });
    }
    return read;
  }

  /**
   * The sources of an artifact from the directories as last read; null when none of them holds it,
   * e.g. after a new build or for an uploaded artifact.
   */
  async sourcesOf(artifactId: string): Promise<EvmSources | null> {
    const location = this.locationOf(artifactId);
    return location ? readSources(location) : null;
  }

  /** The source lines of an artifact's deployed code; null when its build left no source map or sources. */
  sourceLinesOf(artifact: EvmArtifact): Promise<SourceLines | null> {
    if (!this.lines.has(artifact.id)) this.lines.set(artifact.id, this.readLines(artifact));
    return this.lines.get(artifact.id)!;
  }

  private async readLines(artifact: EvmArtifact): Promise<SourceLines | null> {
    const location = this.locationOf(artifact.id);
    if (!location) return null;
    const [map, sources] = await Promise.all([readSourceMap(location), readSources(location)]);
    return map && sources.files.length > 0 ? new SourceLines(artifact.runtimeCode, map.sourceMap, map.paths, sources.files) : null;
  }

  private locationOf(artifactId: string): SourceLocation | undefined {
    for (const locations of this.sources.values()) {
      const location = locations.get(artifactId);
      if (location) return location;
    }
    return undefined;
  }
}

/** Name, size and modification time of every artifact file; changes whenever a build rewrites one. */
async function fingerprintOf(directory: string): Promise<string> {
  const files = await artifactFiles(directory);
  const entries = await Promise.all(
    files.map(async (file) => {
      const info = await stat(join(directory, file));
      return `${file}:${info.size}:${info.mtimeMs}`;
    })
  );
  return entries.join('\n');
}

/** Unmatched code remembered at most; then the memory starts over. */
const MAX_UNMATCHED = 10_000;

/**
 * Verifies deployed contracts by comparing their code with compiled artifacts, the way a
 * Foundry or Hardhat project produces them. No compiler runs and no source leaves the machine.
 */
export class EvmVerifier {
  private readonly adapter: ChainAdapter;
  private readonly storage: Storage;
  /**
   * Code that matched none of the stored artifacts, by hash, with how many there were. Artifacts are only ever added,
   * so the same code is compared again only once more have come in, not on every view of its page.
   */
  private readonly unmatched = new Map<string, number>();

  constructor(adapter: ChainAdapter, storage: Storage) {
    this.adapter = adapter;
    this.storage = storage;
  }

  /**
   * Compares the contract at the address with the given artifacts, or with all stored ones,
   * and stores the best match: full before partial. Given artifacts are stored only when one matches, and only
   * improve what is stored: a full match stays, and a partial one is not swapped for another partial one.
   */
  async verify(address: string, artifacts?: readonly EvmArtifact[]): Promise<EvmVerifiedContract | null> {
    const chainId = this.adapter.chain.id;
    const code = await this.adapter.code(address);
    if (code === '0x') return null;
    const candidates = artifacts ?? (await this.storage.artifacts());
    const codeKey = artifacts ? null : createHash('sha256').update(code).digest('hex');
    if (codeKey && this.unmatched.get(codeKey) === candidates.length) return null;
    let best: EvmVerifiedContract | null = null;
    for (const artifact of candidates) {
      const match = matchCode(code, artifact);
      if (match && (!best || (best.match === 'partial' && match === 'full'))) {
        best = { chainId, address, match, artifact };
      }
      if (best?.match === 'full') break;
    }
    if (!best) {
      if (codeKey) {
        if (this.unmatched.size >= MAX_UNMATCHED) this.unmatched.clear();
        this.unmatched.set(codeKey, candidates.length);
      }
      return null;
    }
    if (artifacts) {
      const stored = await this.storage.verifiedContract(chainId, address);
      if (stored && (stored.match === 'full' || best.match === 'partial')) return stored;
      await this.storage.saveArtifacts([best.artifact]);
    }
    await this.storage.saveVerifiedContract(chainId, address, best.artifact.id, best.match);
    return best;
  }

  /** The stored verification, or a new attempt against the stored artifacts. */
  async verified(address: string): Promise<EvmVerifiedContract | null> {
    return (await this.storage.verifiedContract(this.adapter.chain.id, address)) ?? this.verify(address);
  }

  /** Tries the contracts created in these new blocks, by transactions or by other contracts; returns how many it verified. */
  async verifyCreatedIn(blocks: readonly BlockHeader[]): Promise<number> {
    const first = blocks[0];
    const last = blocks.at(-1);
    if (!first || !last || blocks.every((block) => block.transactionCount === 0)) return 0;
    let verified = 0;
    for (const address of await this.storage.createdContracts(this.adapter.chain.id, { from: first.number, to: last.number })) {
      if (await this.verify(address)) verified++;
    }
    return verified;
  }

  /** Tries every contract created on the chain that is not verified yet, e.g. after new artifacts came in; returns how many it verified. */
  async verifyCreatedContracts(): Promise<number> {
    return this.verifyAddresses(await this.storage.createdContracts(this.adapter.chain.id));
  }

  /**
   * Tries the addresses that are not verified yet, e.g. named ones whose creation lies before the first indexed block;
   * addresses without code are skipped. Returns how many it verified.
   */
  async verifyAddresses(addresses: readonly string[]): Promise<number> {
    const wanted = [...new Set(addresses.map((address) => address.toLowerCase()))];
    const known = new Set((await this.storage.verifiedContracts(this.adapter.chain.id, wanted)).map((contract) => contract.address));
    let verified = 0;
    for (const address of wanted) {
      if (!known.has(address) && (await this.verify(address))) verified++;
    }
    return verified;
  }
}
