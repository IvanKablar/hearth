import { describe, expect, it } from 'vitest';
import { LOGIN_LIMIT, LOGIN_WINDOW_MS, LoginAttempts } from './login-attempts.ts';

describe('LoginAttempts', () => {
  it('turns a client away after too many failures within the window, until the window ends', () => {
    let now = 1_000_000;
    const logins = new LoginAttempts(() => now);

    for (let i = 1; i < LOGIN_LIMIT; i++) expect(logins.failed('a')).toBe(false);
    expect(logins.waitOf('a')).toBe(0);
    expect(logins.failed('a')).toBe(true);
    expect(logins.waitOf('a')).toBe(LOGIN_WINDOW_MS / 1000);
    expect(logins.waitOf('b')).toBe(0);

    now += LOGIN_WINDOW_MS - 1000;
    expect(logins.waitOf('a')).toBe(1);
    now += 1000;
    expect(logins.waitOf('a')).toBe(0);
    expect(logins.failed('a')).toBe(false);
  });

  it('forgets the failures of a client that logged in', () => {
    const logins = new LoginAttempts(() => 0);
    for (let i = 1; i < LOGIN_LIMIT; i++) logins.failed('a');
    logins.succeeded('a');

    expect(logins.failed('a')).toBe(false);
    expect(logins.waitOf('a')).toBe(0);
  });
});
