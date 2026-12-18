import { readdir, readFile, stat } from 'node:fs/promises';
import { basename, join } from 'node:path';
import type { BlockHeader, ChainAdapter, EvmArtifact, EvmVerifiedContract, Storage } from '../../core/index.ts';
import { matchCode, parseArtifact } from './verification.ts';

/**
 * Reads all Foundry or Hardhat artifacts below a directory (`out/` or `artifacts/`).
 * Debug files and Hardhat's build info are skipped; so is every file that is no artifact.
 */
export async function readArtifactFiles(directory: string): Promise<EvmArtifact[]> {
  const files = await artifactFiles(directory);
  const artifacts: EvmArtifact[] = [];
  for (const file of files) {
    try {
      const artifact = parseArtifact(JSON.parse(await readFile(join(directory, file), 'utf8')), basename(file, '.json'));
      if (artifact) artifacts.push(artifact);
    } catch {
      // Not JSON or not an artifact.
    }
  }
  return artifacts;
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
      const artifacts = await readArtifactFiles(directory);
      await this.storage.saveArtifacts(artifacts);
      this.fingerprints.set(directory, fingerprint);
      read.push({ directory, artifacts: artifacts.length });
    }
    return read;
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

/**
 * Verifies deployed contracts by comparing their code with compiled artifacts, the way a
 * Foundry or Hardhat project produces them. No compiler runs and no source leaves the machine.
 */
export class EvmVerifier {
  private readonly adapter: ChainAdapter;
  private readonly storage: Storage;

  constructor(adapter: ChainAdapter, storage: Storage) {
    this.adapter = adapter;
    this.storage = storage;
  }

  /**
   * Compares the contract at the address with the given artifacts, or with all stored ones,
   * and stores the best match: full before partial. Given artifacts are stored only when one matches.
   */
  async verify(address: string, artifacts?: readonly EvmArtifact[]): Promise<EvmVerifiedContract | null> {
    const chainId = this.adapter.chain.id;
    const code = await this.adapter.code(address);
    if (code === '0x') return null;
    let best: EvmVerifiedContract | null = null;
    for (const artifact of artifacts ?? (await this.storage.artifacts())) {
      const match = matchCode(code, artifact);
      if (match && (!best || (best.match === 'partial' && match === 'full'))) {
        best = { chainId, address, match, artifact };
      }
      if (best?.match === 'full') break;
    }
    if (!best) return null;
    if (artifacts) await this.storage.saveArtifacts([best.artifact]);
    await this.storage.saveVerifiedContract(chainId, address, best.artifact.id, best.match);
    return best;
  }

  /** The stored verification, or a new attempt against the stored artifacts. */
  async verified(address: string): Promise<EvmVerifiedContract | null> {
    return (await this.storage.verifiedContract(this.adapter.chain.id, address)) ?? this.verify(address);
  }

  /** Tries the contracts created in these new blocks, by transactions or by other contracts. */
  async verifyCreatedIn(blocks: readonly BlockHeader[]): Promise<void> {
    const first = blocks[0];
    const last = blocks.at(-1);
    if (!first || !last || blocks.every((block) => block.transactionCount === 0)) return;
    for (const address of await this.storage.createdContracts(this.adapter.chain.id, { from: first.number, to: last.number })) {
      await this.verify(address);
    }
  }

  /** Tries every contract created on the chain that is not verified yet, e.g. after new artifacts came in. */
  async verifyCreatedContracts(): Promise<number> {
    const chainId = this.adapter.chain.id;
    const created = await this.storage.createdContracts(chainId);
    const known = new Set((await this.storage.verifiedContracts(chainId, created)).map((contract) => contract.address));
    let verified = 0;
    for (const address of created) {
      if (!known.has(address) && (await this.verify(address))) verified++;
    }
    return verified;
  }
}
