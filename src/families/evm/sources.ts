import { access, readdir, readFile, stat } from 'node:fs/promises';
import { basename, dirname, isAbsolute, join, relative, resolve } from 'node:path';
import { keccak256 } from 'viem';
import type { EvmSources } from '../../core/index.ts';

/**
 * Where the sources of an artifact lie. Hardhat keeps them in the build info. Foundry's build info has
 * none; its metadata names each file with a hash, so the files are read from the project and checked.
 */
export type SourceLocation =
  | {
      readonly kind: 'build-info';
      readonly file: string;
      readonly main: string;
      /** The build info with the compiler output: Hardhat 3 keeps it in a file of its own. */
      readonly output: string;
      readonly contract: string;
    }
  | {
      readonly kind: 'project';
      readonly root: string;
      readonly files: Readonly<Record<string, string>>;
      readonly main: string;
      /** The artifact, for its source map, and the build info folder, for the file of each source id. */
      readonly artifactFile: string;
      readonly buildInfo: string;
      readonly sourceId: number | null;
    };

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
    if (!target || Object.keys(files).length === 0) return null;
    const sourceId = typeof json['id'] === 'number' ? json['id'] : null;
    return { kind: 'project', root, files, main: target, artifactFile: join(directory, file), buildInfo: join(directory, 'build-info'), sourceId };
  }
  const main = typeof json['inputSourceName'] === 'string' ? json['inputSourceName'] : json['sourceName'];
  const contract = json['contractName'];
  if (typeof main !== 'string' || typeof contract !== 'string') return null;
  // Hardhat 3 names its build info in the artifact.
  if (typeof json['buildInfoId'] === 'string') {
    if (!/^[\w.-]+$/.test(json['buildInfoId'])) return null;
    const base = join(directory, 'build-info', json['buildInfoId']);
    return { kind: 'build-info', file: `${base}.json`, main, output: `${base}.output.json`, contract };
  }
  // Hardhat 2 names it in the debug file next to the artifact.
  try {
    const debugFile = join(directory, dirname(file), `${basename(file, '.json')}.dbg.json`);
    const debug = JSON.parse(await readFile(debugFile, 'utf8')) as Json;
    if (typeof debug['buildInfo'] !== 'string') return null;
    const buildInfo = resolve(dirname(debugFile), debug['buildInfo']);
    return inside(resolve(directory), buildInfo) ? { kind: 'build-info', file: buildInfo, main, output: buildInfo, contract } : null;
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

/** Source ids of a compiler output: `{ [path]: { id } }`. */
function idsOf(sources: unknown): Record<number, string> {
  if (!isObject(sources)) return {};
  return Object.fromEntries(
    Object.entries(sources).flatMap(([path, source]) => (isObject(source) && typeof source['id'] === 'number' ? [[source['id'], path]] : []))
  );
}

/**
 * The file of each source id of a Foundry artifact. Its build info is not named, so this takes the newest
 * build info that knows the artifact's own file by its id and every file the artifact was compiled from.
 */
async function foundryPaths(location: Extract<SourceLocation, { kind: 'project' }>): Promise<Record<number, string> | null> {
  const names = (await readdir(location.buildInfo).catch(() => [])).filter((name) => name.endsWith('.json'));
  const infos = await Promise.all(
    names.map(async (name) => ({ file: join(location.buildInfo, name), time: (await stat(join(location.buildInfo, name))).mtimeMs }))
  );
  for (const { file } of infos.sort((a, b) => b.time - a.time)) {
    const json = JSON.parse(await readFile(file, 'utf8')) as Json;
    const paths: Record<number, string> = isObject(json['source_id_to_path'])
      ? Object.fromEntries(Object.entries(json['source_id_to_path']).flatMap(([id, path]) => (typeof path === 'string' ? [[Number(id), path]] : [])))
      : idsOf(isObject(json['output']) ? json['output']['sources'] : undefined);
    const known = new Set(Object.values(paths));
    const ownFile = location.sourceId === null || paths[location.sourceId] === location.main;
    if (ownFile && Object.keys(location.files).every((path) => known.has(path))) return paths;
  }
  return null;
}

/** The deployed code's source map and the file of each source id, from where the artifact's sources lie. */
export async function readSourceMap(location: SourceLocation): Promise<{ sourceMap: string; paths: Record<number, string> } | null> {
  try {
    if (location.kind === 'build-info') {
      const json = JSON.parse(await readFile(location.output, 'utf8')) as { output?: { contracts?: unknown; sources?: unknown } };
      const contracts = json.output?.contracts as Record<string, Record<string, { evm?: { deployedBytecode?: { sourceMap?: unknown } } }>> | undefined;
      const sourceMap = contracts?.[location.main]?.[location.contract]?.evm?.deployedBytecode?.sourceMap;
      return typeof sourceMap === 'string' && sourceMap ? { sourceMap, paths: idsOf(json.output?.sources) } : null;
    }
    const artifact = JSON.parse(await readFile(location.artifactFile, 'utf8')) as Json;
    const deployed = isObject(artifact['deployedBytecode']) ? artifact['deployedBytecode'] : {};
    if (typeof deployed['sourceMap'] !== 'string' || !deployed['sourceMap']) return null;
    const paths = await foundryPaths(location);
    return paths ? { sourceMap: deployed['sourceMap'], paths } : null;
  } catch {
    // Missing or not JSON: then there are no lines to point to.
    return null;
  }
}
