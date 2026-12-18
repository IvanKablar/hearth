import { readFile, stat } from 'node:fs/promises';

const ADDRESS = /^0x[0-9a-fA-F]{40}$/;

/** `PRICE_FEED` → `Price feed`; a trailing `_ADDRESS` is left out, so `OWNER_ADDRESS` → `Owner`. */
export function nameOfKey(key: string): string {
  const words = key.replace(/_ADDRESS$/i, '').split(/[_\s]+/).filter(Boolean).map((word) => word.toLowerCase());
  const text = words.join(' ');
  return text.charAt(0).toUpperCase() + text.slice(1);
}

/**
 * Names for addresses from one file: JSON `{ "0x…": "Name" }`, or `KEY=0x…` lines as in env files
 * (other lines are ignored). Addresses are lowercased; several names for one address are joined.
 */
export function parseLabels(text: string, fileName: string): Map<string, string> {
  const names = new Map<string, string>();
  const add = (address: string, raw: string) => {
    const name = raw.trim();
    if (!name) return;
    const key = address.toLowerCase();
    const known = names.get(key);
    names.set(key, known && !known.split(' / ').includes(name) ? `${known} / ${name}` : (known ?? name));
  };
  if (fileName.endsWith('.json')) {
    const json = JSON.parse(text) as unknown;
    if (typeof json !== 'object' || json === null || Array.isArray(json)) throw new Error(`${fileName}: expected an object of address → name`);
    for (const [address, name] of Object.entries(json)) if (ADDRESS.test(address) && typeof name === 'string') add(address, name);
    return names;
  }
  for (const line of text.split(/\r?\n/)) {
    const match = line.trim().match(/^(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=\s*["']?(0x[0-9a-fA-F]{40})["']?\s*$/);
    if (match) add(match[2]!, nameOfKey(match[1]!));
  }
  return names;
}

/**
 * Label files, read again when one of them changed (size or time), so a new deployment's names
 * appear without a restart. A missing file counts as empty until it exists.
 */
export class LabelFiles {
  private readonly paths: readonly string[];
  private fingerprint = '';
  private names: Readonly<Record<string, string>> = {};

  constructor(paths: readonly string[]) {
    this.paths = paths;
  }

  async current(): Promise<Readonly<Record<string, string>>> {
    const stats = await Promise.all(this.paths.map((path) => stat(path).catch(() => null)));
    const fingerprint = stats.map((s, i) => `${this.paths[i]}:${s ? `${s.size}:${s.mtimeMs}` : '-'}`).join('|');
    if (fingerprint === this.fingerprint) return this.names;
    const merged = new Map<string, string>();
    for (const [i, path] of this.paths.entries()) {
      if (!stats[i]) continue;
      try {
        for (const [address, name] of parseLabels(await readFile(path, 'utf8'), path)) {
          const known = merged.get(address);
          merged.set(address, known && known !== name ? `${known} / ${name}` : name);
        }
      } catch (error) {
        console.warn(`Labels: ${path}: ${error instanceof Error ? error.message : String(error)}`);
      }
    }
    this.names = Object.fromEntries(merged);
    this.fingerprint = fingerprint;
    return this.names;
  }
}
