import { mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { devTokenFrom } from './dev-token.ts';

describe('devTokenFrom', () => {
  let dir = '';
  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), 'hearth-token-'));
  });
  afterEach(() => rm(dir, { recursive: true, force: true }));

  it('creates a random token once, readable by its user only, and keeps it', async () => {
    const file = join(dir, 'home', '.hearth', 'dev-token');
    const token = await devTokenFrom(undefined, file);

    expect(token).toMatch(/^[0-9a-f]{32}$/);
    expect((await stat(file)).mode & 0o777).toBe(0o600);
    expect((await readFile(file, 'utf8')).trim()).toBe(token);
    expect(await devTokenFrom('', file)).toBe(token);
  });

  it('prefers the configured token and leaves the file alone', async () => {
    const file = join(dir, 'dev-token');
    expect(await devTokenFrom(' from-env ', file)).toBe('from-env');
    await expect(stat(file)).rejects.toThrow();
  });

  it('refuses an empty file instead of running without protection', async () => {
    const file = join(dir, 'dev-token');
    await writeFile(file, '\n');
    await expect(devTokenFrom(undefined, file)).rejects.toThrow('is empty');
  });
});
