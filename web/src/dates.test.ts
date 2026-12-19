import { describe, expect, it } from 'vitest';
import { inputValueOf, namesDate, secondsOf } from './dates.ts';

describe('namesDate', () => {
  it('knows the usual names of dates in contracts', () => {
    for (const name of ['unlockTime', 'releaseDate', 'EXPIRATION', 'deadline', '_expiry', 'validUntil', 'timestamp', 'periodEnd', 'created_at', 'rentDueDate']) {
      expect([name, namesDate(name, 'uint256')]).toEqual([name, true]);
    }
    expect(namesDate('vestingDates', 'uint256[]')).toBe(true);
    expect(namesDate('start', 'uint64')).toBe(true);
  });

  it('leaves other numbers and other types alone', () => {
    for (const name of ['totalSupply', 'secondsLeft', 'sender', 'startPrice', 'lendingRate', 'updates', 'out0', '']) {
      expect([name, namesDate(name, 'uint256')]).toEqual([name, false]);
    }
    expect(namesDate('date', 'string')).toBe(false);
    expect(namesDate('time', 'uint16')).toBe(false);
  });
});

describe('secondsOf', () => {
  it('takes unix seconds of this century only', () => {
    expect(secondsOf('1829242420')).toBe(1829242420);
    for (const value of ['0', '31536000', '1000000000000000000', '9999999999', 'text', true, null]) expect(secondsOf(value)).toBeNull();
  });
});

describe('inputValueOf', () => {
  it('gives a local date field value that means the same second', () => {
    expect(new Date(inputValueOf(1829242420)).getTime()).toBe(1829242420000);
  });
});
