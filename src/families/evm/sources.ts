import { access, readFile } from 'node:fs/promises';
import { basename, dirname, isAbsolute, join, relative, resolve } from 'node:path';
import { keccak256 } from 'viem';
import type { EvmSources } from '../../core/index.ts';

/**
 * Where the sources of an artifact lie. Hardhat keeps them in the build info. Foundry's build info has
 * none; its metadata names each file with a hash, so the files are read from the project and checked.
 */
export type SourceLocation =
  | { readonly kind: 'build-info'; readonly file: string; readonly main: string }
  | { readonly kind: 'project'; readonly root: string; readonly files: Readonly<Record<string, string>>; readonly main: string };

type Json = Record<string, unknown>;

const isObject = (value: unknown): value is Json => typeof value === 'object' && value !== null && !Array.isArray(value);

/** Whether the path stays inside the directory. */
const inside = (directory: string, path: string) => {
  const rest = relative(directory, path);
  return rest !== '' && !rest.startsWith('..') && !isAbsolute(rest);
};

/** The Foundry project an artifact directory belongs to: the nearest folder above with a `foundry.toml`, else the parent. */
export async function projectRootOf(directory: string): Promise<string> {
  for (let folder = resolve(directory); ; folder = dirname(folder)) {
    const found = await access(join(folder, 'foundry.toml')).then(() => true, () => false);
    if (found) return folder;
    if (dirname(folder) === folder) return dirname(resolve(directory));
  }
}

/**
 * Where the sources of the artifact in `file` (relative to the artifact directory) lie; null when the build
 * left nothing to find them by. `root` is the Foundry project of the directory.
 */
export async function sourceLocationOf(json: Json, file: string, directory: string, root: string): Promise<SourceLocation | null> {
  const deployed = json['deployedBytecode'];
  // Foundry: the metadata lists every file the contract was compiled from, relative to the project.
  if (isObject(deployed)) {
    const metadata = isObject(json['metadata']) ? json['metadata'] : {};
    const sources = isObject(metadata['sources']) ? metadata['sources'] : {};
    const settings = isObject(metadata['settings']) ? metadata['settings'] : {};
    const target = isObject(settings['compilationTarget']) ? Object.keys(settings['compilationTarget'])[0] : undefined;
    const files = Object.fromEntries(
      Object.entries(sources).flatMap(([path, source]) => (isObject(source) && typeof source['keccak256'] === 'string' ? [[path, source['keccak256']]] : []))
    );
    return target && Object.keys(files).length > 0 ? { kind: 'project', root, files, main: target } : null;
  }
  const main = typeof json['inputSourceName'] === 'string' ? json['inputSourceName'] : json['sourceName'];
  if (typeof main !== 'string') return null;
  // Hardhat 3 names its build info in the artifact.
  if (typeof json['buildInfoId'] === 'string') {
    return /^[\w.-]+$/.test(json['buildInfoId']) ? { kind: 'build-info', file: join(directory, 'build-info', `${json['buildInfoId']}.json`), main } : null;
  }
  // Hardhat 2 names it in the debug file next to the artifact.
  try {
    const debugFile = join(directory, dirname(file), `${basename(file, '.json')}.dbg.json`);
    const debug = JSON.parse(await readFile(debugFile, 'utf8')) as Json;
    if (typeof debug['buildInfo'] !== 'string') return null;
    const buildInfo = resolve(dirname(debugFile), debug['buildInfo']);
    return inside(resolve(directory), buildInfo) ? { kind: 'build-info', file: buildInfo, main } : null;
  } catch {
    return null;
  }
}

/** Reads the sources from where they lie. Foundry files that changed since the build are not shown. */
export async function readSources(location: SourceLocation): Promise<EvmSources> {
  if (location.kind === 'build-info') {
    let json: { input?: { sources?: unknown } };
    try {
      json = JSON.parse(await readFile(location.file, 'utf8')) as typeof json;
    } catch {
      // An artifact can outlive its build info, e.g. when Hardhat cleaned up after a later build.
      return { main: location.main, files: [], missing: [{ path: location.main, reason: 'the build info is gone' }] };
    }
    const sources = isObject(json.input?.sources) ? json.input.sources : {};
    const files: { path: string; content: string }[] = [];
    const missing: { path: string; reason: string }[] = [];
    for (const [path, source] of Object.entries(sources).sort(([a], [b]) => a.localeCompare(b))) {
      if (isObject(source) && typeof source['content'] === 'string') files.push({ path, content: source['content'] });
      else missing.push({ path, reason: 'not in the build info' });
    }
    return { main: location.main, files, missing };
  }
  const files: { path: string; content: string }[] = [];
  const missing: { path: string; reason: string }[] = [];
  for (const [path, hash] of Object.entries(location.files).sort(([a], [b]) => a.localeCompare(b))) {
    const full = resolve(location.root, path);
    if (!inside(location.root, full)) {
      missing.push({ path, reason: 'outside the project' });
      continue;
    }
    const bytes = await readFile(full).catch(() => null);
    if (!bytes) missing.push({ path, reason: 'not found' });
    else if (keccak256(bytes) !== hash.toLowerCase()) missing.push({ path, reason: 'changed since the build' });
    else files.push({ path, content: bytes.toString('utf8') });
  }
  return { main: location.main, files, missing };
}
