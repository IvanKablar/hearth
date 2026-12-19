import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { accessFrom } from './access.ts';

describe('accessFrom', () => {
  let dir = '';
  let file = '';
  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), 'hearth-access-'));
    file = join(dir, 'password');
  });
  afterEach(() => rm(dir, { recursive: true, force: true }));

  it('needs no password while only this machine reaches Hearth', async () => {
    expect(await accessFrom({}, file)).toEqual({ host: '127.0.0.1', password: null, tls: null, unencrypted: false });
  });

  it('refuses to let other machines in without a password', async () => {
    await expect(accessFrom({ HEARTH_HOST: '0.0.0.0' }, file)).rejects.toThrow('put a password into');
    await expect(accessFrom({ HEARTH_HOST: '0.0.0.0', HEARTH_PASSWORD: ' ' }, file)).rejects.toThrow('put a password into');
  });

  it('reads the password from the file, and the environment wins', async () => {
    await writeFile(file, 'from file\n');
    expect(await accessFrom({ HEARTH_HOST: '0.0.0.0' }, file)).toMatchObject({ password: 'from file', unencrypted: true });
    expect(await accessFrom({ HEARTH_PASSWORD: 'from env' }, file)).toMatchObject({ password: 'from env' });
  });

  it('refuses an empty password file', async () => {
    await writeFile(file, '\n');
    await expect(accessFrom({}, file)).rejects.toThrow('is empty');
  });

  it('serves HTTPS with certificate and key, and refuses only one of them', async () => {
    const [cert, key] = [join(dir, 'cert.pem'), join(dir, 'key.pem')];
    await writeFile(cert, 'CERT');
    await writeFile(key, 'KEY');
    const env = { HEARTH_HOST: '0.0.0.0', HEARTH_PASSWORD: 'secret', HEARTH_TLS_CERT: cert };

    expect(await accessFrom({ ...env, HEARTH_TLS_KEY: key }, file)).toMatchObject({ tls: { cert: 'CERT', key: 'KEY' }, unencrypted: false });
    await expect(accessFrom(env, file)).rejects.toThrow('needs both');
  });
});
