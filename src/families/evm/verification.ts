import { keccak256, stringToHex } from 'viem';
import type { CodeRange, EvmArtifact, StorageLayout, VerificationMatch } from '../../core/index.ts';

type Json = Record<string, unknown>;

const isObject = (value: unknown): value is Json => typeof value === 'object' && value !== null && !Array.isArray(value);

/** All `{ start, length }` entries of link or immutable references, however deeply they are nested. */
function rangesIn(references: unknown): CodeRange[] {
  if (Array.isArray(references)) return references.flatMap(rangesIn);
  if (!isObject(references)) return [];
  if (typeof references['start'] === 'number' && typeof references['length'] === 'number') {
    return [{ start: references['start'], length: references['length'] }];
  }
  return Object.values(references).flatMap(rangesIn);
}

function artifactOf(
  name: string,
  sourcePath: string,
  compiler: string | null,
  abi: unknown[],
  runtimeCode: string,
  maskedRanges: CodeRange[],
  storageLayout: StorageLayout | null
): EvmArtifact | null {
  // Interfaces and abstract contracts have no runtime code; nothing can be deployed from them.
  if (!/^0x[0-9a-fA-F_$]{2,}$/.test(runtimeCode)) return null;
  const hash = keccak256(stringToHex(runtimeCode.toLowerCase())).slice(2, 14);
  return { id: `${sourcePath}:${name}:${hash}`, name, sourcePath, compiler, abi, runtimeCode, maskedRanges, storageLayout };
}

/** A solc `storageLayout` output, or null when the value is none. */
export function storageLayoutOf(value: unknown): StorageLayout | null {
  return isObject(value) && Array.isArray(value['storage']) && isObject(value['types']) ? (value as unknown as StorageLayout) : null;
}

/**
 * Reads a compiled contract from a Foundry artifact (`out/X.sol/X.json`) or a Hardhat artifact
 * (`artifacts/contracts/X.sol/X.json`, Hardhat 2 or 3). Returns null for anything else and for
 * contracts without runtime code. Hardhat 2 artifacts do not list immutables, so contracts
 * with immutables only match with Foundry or Hardhat 3 artifacts.
 *
 * `fileName` serves as contract name when a Foundry artifact has no metadata.
 */
export function parseArtifact(json: unknown, fileName = 'Contract'): EvmArtifact | null {
  if (!isObject(json) || !Array.isArray(json['abi'])) return null;
  const abi = json['abi'] as unknown[];

  // Foundry: bytecode objects with link and immutable references, metadata names the source.
  const deployed = json['deployedBytecode'];
  if (isObject(deployed) && typeof deployed['object'] === 'string') {
    const metadata = isObject(json['metadata']) ? json['metadata'] : {};
    const settings = isObject(metadata['settings']) ? metadata['settings'] : {};
    const target = isObject(settings['compilationTarget']) ? Object.entries(settings['compilationTarget'])[0] : undefined;
    const compiler = isObject(metadata['compiler']) && typeof metadata['compiler']['version'] === 'string'
      ? metadata['compiler']['version']
      : null;
    const code = deployed['object'].startsWith('0x') ? deployed['object'] : `0x${deployed['object']}`;
    return artifactOf(
      typeof target?.[1] === 'string' ? target[1] : fileName,
      target?.[0] ?? fileName,
      compiler,
      abi,
      code,
      [...rangesIn(deployed['linkReferences']), ...rangesIn(deployed['immutableReferences'])],
      storageLayoutOf(json['storageLayout'])
    );
  }

  // Hardhat 2 (`hh-sol-artifact-1`) and 3 (`hh3-artifact-1`).
  if (typeof deployed === 'string' && typeof json['contractName'] === 'string' && typeof json['sourceName'] === 'string') {
    const buildInfo = typeof json['buildInfoId'] === 'string' ? json['buildInfoId'] : '';
    const version = buildInfo.match(/^solc-(\d+)_(\d+)_(\d+)/);
    return artifactOf(
      json['contractName'],
      json['sourceName'],
      version ? `${version[1]}.${version[2]}.${version[3]}` : null,
      abi,
      deployed,
      [...rangesIn(json['deployedLinkReferences']), ...rangesIn(json['immutableReferences'])],
      // Hardhat keeps the layout in the build info, not in the artifact; the directory reader adds it.
      null
    );
  }
  return null;
}

/** Hex without `0x`, lowercase, with the ranges zeroed. */
function masked(code: string, ranges: readonly CodeRange[]): string {
  let hex = (code.startsWith('0x') ? code.slice(2) : code).toLowerCase();
  for (const { start, length } of ranges) {
    if (2 * (start + length) > hex.length) continue;
    hex = hex.slice(0, 2 * start) + '0'.repeat(2 * length) + hex.slice(2 * (start + length));
  }
  return hex;
}

/**
 * Code without the CBOR metadata Solidity appends: its length sits in the last two bytes and the
 * metadata starts with a CBOR map. Unchanged when the code has no such ending.
 */
function withoutMetadata(hex: string): string {
  if (hex.length < 4) return hex;
  const cut = (parseInt(hex.slice(-4), 16) + 2) * 2;
  if (cut > hex.length) return hex;
  const first = parseInt(hex.slice(hex.length - cut, hex.length - cut + 2), 16);
  return first >= 0xa1 && first <= 0xa7 ? hex.slice(0, hex.length - cut) : hex;
}

/**
 * A library's code starts with `PUSH20 <own address> ADDRESS EQ`, which stops calls that are not
 * delegate calls. The compiler leaves the address zero; deployment writes the library's address in.
 */
const LIBRARY_GUARD = /^0x730{40}3014/i;
const LIBRARY_ADDRESS: CodeRange = { start: 1, length: 20 };

/**
 * Whether deployed code comes from the artifact. Immutables, linked library addresses and a
 * library's own address are set at deployment and differ by nature, so they are left out on both sides.
 */
export function matchCode(deployedCode: string, artifact: EvmArtifact): VerificationMatch | null {
  const ranges = LIBRARY_GUARD.test(artifact.runtimeCode) ? [...artifact.maskedRanges, LIBRARY_ADDRESS] : artifact.maskedRanges;
  const deployed = masked(deployedCode, ranges);
  const reference = masked(artifact.runtimeCode, ranges);
  if (deployed.length === 0) return null;
  if (deployed === reference) return 'full';
  const deployedLogic = withoutMetadata(deployed);
  const referenceLogic = withoutMetadata(reference);
  if (deployedLogic !== deployed && referenceLogic !== reference && deployedLogic === referenceLogic) return 'partial';
  return null;
}
