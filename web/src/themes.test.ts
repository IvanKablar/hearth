import { describe, expect, it } from 'vitest';
import { themeFor } from './themes.ts';

describe('themeFor', () => {
  it('shows the chosen theme whatever the system prefers', () => {
    expect(themeFor('ash', true)).toBe('ash');
    expect(themeFor('forge', false)).toBe('forge');
  });

  it('follows the system without a choice, also when the saved theme no longer exists', () => {
    expect(themeFor(null, true)).toBe('forge');
    expect(themeFor(null, false)).toBe('ash');
    expect(themeFor('gone', false)).toBe('ash');
  });
});
