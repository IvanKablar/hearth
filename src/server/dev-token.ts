import { randomBytes } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';

/** Where the dev token lives when none is configured: one per user, the same at every start. */
export const DEV_TOKEN_FILE = join(homedir(), '.hearth', 'dev-token');

/**
 * The token that protects the dev controls: the configured one, else the one in `file`, which is created
 * with a random token at the first start and readable by its user only.
 */
export async function devTokenFrom(configured: string | undefined, file: string): Promise<string> {
  if (configured?.trim()) return configured.trim();
  try {
    await mkdir(dirname(file), { recursive: true, mode: 0o700 });
    const token = randomBytes(16).toString('hex');
    // `wx` never overwrites: two Hearths starting at once end up with the same token.
    await writeFile(file, `${token}\n`, { mode: 0o600, flag: 'wx' });
    return token;
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code === 'EROFS' || code === 'EACCES' || code === 'ENOENT') {
      throw new Error(`Cannot keep the dev token in ${file} (${code}): set HEARTH_DEV_TOKEN, or HEARTH_READ_ONLY=true`, { cause: error });
    }
    if (code !== 'EEXIST') throw error;
    const token = (await readFile(file, 'utf8')).trim();
    if (!token) throw new Error(`${file} is empty; delete it and Hearth creates a new token`, { cause: error });
    return token;
  }
}
