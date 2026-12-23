import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { accessFrom, hostnameOf } from './access.ts';

describe('hostnameOf', () => {
  it('takes the name of a Host header without port, in lower case', () => {
    expect(hostnameOf('LocalHost:7777')).toBe('localhost');
    expect(hostnameOf('127.0.0.1')).toBe('127.0.0.1');
    expect(hostnameOf('[::1]:7777')).toBe('[::1]');
    expect(hostnameOf('[::1')).toBeNull();
    expect(hostnameOf(' ')).toBeNull();
    expect(hostnameOf(undefined)).toBeNull();
  });
});

describe('accessFrom', () => {
  let dir = '';
  let file = '';
  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), 'hearth-access-'));
    file = join(dir, 'password');
  });
  afterEach(() => rm(dir, { recursive: true, force: true }));

  it('needs no password while only this machine reaches Hearth', async () => {
    expect(await accessFrom({}, file)).toEqual({
      hosts: ['127.0.0.1'], password: null, tls: null, unencrypted: false, hostnames: ['localhost', '127.0.0.1', '[::1]']
    });
  });

  it('answers to the names of this machine and the configured ones; open to others, to any name unless names are set', async () => {
    const named = { HEARTH_HOSTNAMES: 'Hearth.Example:7777, [fd00::1]' };
    expect((await accessFrom(named, file)).hostnames).toEqual(['localhost', '127.0.0.1', '[::1]', 'hearth.example', '[fd00::1]']);
    expect((await accessFrom({ HEARTH_HOST: '0.0.0.0', HEARTH_PASSWORD: 'secret' }, file)).hostnames).toBeNull();
    expect((await accessFrom({ HEARTH_HOST: '0.0.0.0', HEARTH_PASSWORD: 'secret', ...named }, file)).hostnames).toContain('hearth.example');
  });

  it('listens on several addresses, e.g. both loopbacks; one address beyond this machine opens it', async () => {
    expect(await accessFrom({ HEARTH_HOST: '127.0.0.1, ::1' }, file)).toMatchObject({ hosts: ['127.0.0.1', '::1'], password: null, unencrypted: false });
    await expect(accessFrom({ HEARTH_HOST: '127.0.0.1,0.0.0.0' }, file)).rejects.toThrow('HEARTH_HOST=127.0.0.1,0.0.0.0 lets other machines in');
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
