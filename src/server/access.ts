import { readFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';

/** Where the password is read from when `HEARTH_PASSWORD` is not set. Created by the operator, never by Hearth. */
export const PASSWORD_FILE = join(homedir(), '.hearth', 'password');

/** Addresses only this machine reaches. */
const THIS_MACHINE = ['127.0.0.1', '::1', 'localhost'];

/** Who reaches Hearth and how. */
export interface Access {
  readonly host: string;
  /** Asked for every request; none is needed while only this machine reaches Hearth. */
  readonly password: string | null;
  /** Certificate and key in PEM; HTTPS when set. */
  readonly tls: { readonly cert: string; readonly key: string } | null;
  /** Other machines reach Hearth without encryption. */
  readonly unencrypted: boolean;
}

/** Reads the access settings. Throws rather than opening Hearth to other machines without a password. */
export async function accessFrom(env: Readonly<Record<string, string | undefined>>, passwordFile: string): Promise<Access> {
  const host = env['HEARTH_HOST']?.trim() || '127.0.0.1';
  const open = !THIS_MACHINE.includes(host);

  const password = env['HEARTH_PASSWORD']?.trim() || (await passwordIn(passwordFile));
  if (open && !password) {
    throw new Error(`HEARTH_HOST=${host} lets other machines in: put a password into ${passwordFile} or set HEARTH_PASSWORD`);
  }

  const certFile = env['HEARTH_TLS_CERT']?.trim();
  const keyFile = env['HEARTH_TLS_KEY']?.trim();
  if (!certFile !== !keyFile) throw new Error('HTTPS needs both HEARTH_TLS_CERT and HEARTH_TLS_KEY');
  const tls = certFile && keyFile ? { cert: await readFile(certFile, 'utf8'), key: await readFile(keyFile, 'utf8') } : null;

  return { host, password, tls, unencrypted: open && !tls };
}

async function passwordIn(file: string): Promise<string | null> {
  let password;
  try {
    password = (await readFile(file, 'utf8')).trim();
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
    throw error;
  }
  if (!password) throw new Error(`${file} is empty; write a password into it or delete it`);
  return password;
}
