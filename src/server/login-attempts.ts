/** Failed logins a client may make within the window before it is turned away. */
export const LOGIN_LIMIT = 10;
/** How long failed logins count; a client turned away may try again when it ends. */
export const LOGIN_WINDOW_MS = 15 * 60_000;
/** Clients remembered at most, so many addresses cannot fill the memory; the oldest go first. */
const MAX_CLIENTS = 10_000;

/** Failed logins per client, to slow down guessing the password. */
export class LoginAttempts {
  private readonly failures = new Map<string, { count: number; since: number }>();
  private readonly now: () => number;

  constructor(now: () => number = Date.now) {
    this.now = now;
  }

  /** Seconds until the client may try again; 0 when it may try now. */
  waitOf(client: string): number {
    const entry = this.current(client);
    if (!entry || entry.count < LOGIN_LIMIT) return 0;
    return Math.ceil((entry.since + LOGIN_WINDOW_MS - this.now()) / 1000);
  }

  /** Counts a failed login. True when it is the one that turns the client away. */
  failed(client: string): boolean {
    const entry = this.current(client) ?? { count: 0, since: this.now() };
    entry.count++;
    // Newest last, so the oldest go first when there are too many.
    this.failures.delete(client);
    this.failures.set(client, entry);
    for (const oldest of this.failures.keys()) {
      if (this.failures.size <= MAX_CLIENTS) break;
      this.failures.delete(oldest);
    }
    return entry.count === LOGIN_LIMIT;
  }

  succeeded(client: string): void {
    this.failures.delete(client);
  }

  private current(client: string) {
    const entry = this.failures.get(client);
    if (entry && this.now() - entry.since >= LOGIN_WINDOW_MS) {
      this.failures.delete(client);
      return undefined;
    }
    return entry;
  }
}
