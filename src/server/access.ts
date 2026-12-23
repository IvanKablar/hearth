import { readFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';

/** Where the password is read from when `HEARTH_PASSWORD` is not set. Created by the operator, never by Hearth. */
export const PASSWORD_FILE = join(homedir(), '.hearth', 'password');

/** Addresses only this machine reaches. */
const THIS_MACHINE = ['127.0.0.1', '::1', 'localhost'];

/** Names of this machine as they stand in a request's `Host` header. */
const LOCAL_NAMES = ['localhost', '127.0.0.1', '[::1]'];

/** Who reaches Hearth and how. */
export interface Access {
  /** Addresses to listen on, e.g. both loopbacks behind a proxy that reaches `localhost` by IPv4 or IPv6. */
  readonly hosts: readonly string[];
  /** Asked for every request; none is needed while only this machine reaches Hearth. */
  readonly password: string | null;
  /** Certificate and key in PEM; HTTPS when set. */
  readonly tls: { readonly cert: string; readonly key: string } | null;
  /** Other machines reach Hearth without encryption. */
  readonly unencrypted: boolean;
  /**
   * The host names Hearth answers to; null for any. Without them a web page could point its own name at this
   * machine and read Hearth through the visitor's browser (DNS rebinding).
   */
  readonly hostnames: readonly string[] | null;
}

/** The host name of a `Host` header, without port, in lower case; IPv6 addresses keep their brackets. */
export function hostnameOf(header: string | undefined): string | null {
  const host = header?.trim().toLowerCase();
  if (!host) return null;
  if (host.startsWith('[')) return host.includes(']') ? host.slice(0, host.indexOf(']') + 1) : null;
  return host.split(':')[0] || null;
}

/** Reads the access settings. Throws rather than opening Hearth to other machines without a password. */
export async function accessFrom(env: Readonly<Record<string, string | undefined>>, passwordFile: string): Promise<Access> {
  const listed = (env['HEARTH_HOST'] ?? '').split(',').map((host) => host.trim()).filter(Boolean);
  const hosts = listed.length > 0 ? [...new Set(listed)] : ['127.0.0.1'];
  const open = hosts.some((host) => !THIS_MACHINE.includes(host));
  const host = hosts.join(',');

  const password = env['HEARTH_PASSWORD']?.trim() || (await passwordIn(passwordFile));
  if (open && !password) {
    throw new Error(`HEARTH_HOST=${host} lets other machines in: put a password into ${passwordFile} or set HEARTH_PASSWORD`);
  }

  const certFile = env['HEARTH_TLS_CERT']?.trim();
  const keyFile = env['HEARTH_TLS_KEY']?.trim();
  if (!certFile !== !keyFile) throw new Error('HTTPS needs both HEARTH_TLS_CERT and HEARTH_TLS_KEY');
  const tls = certFile && keyFile ? { cert: await readFile(certFile, 'utf8'), key: await readFile(keyFile, 'utf8') } : null;

  // Only this machine: its own names and the configured ones, as nothing else guards Hearth. Open to other machines:
  // the configured names, else any, as the password guards Hearth then.
  // IPv6 addresses in brackets, as in a URL.
  const named = (env['HEARTH_HOSTNAMES'] ?? '').split(',').map(hostnameOf).filter((name): name is string => name !== null);
  const hostnames = !open || named.length > 0 ? [...new Set([...LOCAL_NAMES, ...named])] : null;

  return { hosts, password, tls, unencrypted: open && !tls, hostnames };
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
