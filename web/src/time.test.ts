import { describe, expect, it } from 'vitest';
import { clockNote, duration, shortTime, time } from './time.ts';

describe('shortTime', () => {
  it('leaves out the date only on the same day', () => {
    const noon = new Date(2026, 11, 21, 12).getTime() / 1000;
    expect(shortTime(noon - 60, noon)).toBe(new Date((noon - 60) * 1000).toLocaleTimeString());
    expect(shortTime(noon - 86_400, noon)).toBe(time(noon - 86_400));
  });
});

describe('duration', () => {
  it('takes the largest unit that fits', () => {
    expect([1, 59, 60, 7200, 86_400, 30 * 86_400, 800 * 86_400].map(duration)).toEqual([
      '1 second', '59 seconds', '1 minute', '2 hours', '1 day', '30 days', '2 years'
    ]);
  });
});

describe('clockNote', () => {
  it('says when the chain is ahead or its last block is old, and nothing in between', () => {
    expect(clockNote(1000 + 30 * 86_400, 1003)).toBe('30 days ahead');
    expect(clockNote(1000, 1000 + 3 * 3600)).toBe('3 hours ago');
    expect(clockNote(1000, 1030)).toBeNull();
  });
});
