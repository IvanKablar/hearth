/** Words that name a point in time wherever they stand, e.g. `releaseDate`, `timeOfRelease`. */
const ANYWHERE = new Set([
  'time', 'times', 'timestamp', 'timestamps', 'date', 'dates', 'deadline', 'deadlines',
  'expiry', 'expiration', 'expires', 'until', 'due'
]);

/** Words that do so only at the end: `periodStart` is a time, `startPrice` is not. */
const AT_THE_END = new Set(['start', 'end', 'begin', 'since', 'at']);

const FROM = 1_000_000_000; // 9 September 2001
const TO = 4_102_444_800; // 1 January 2100

const wordsOf = (name: string) => name.replace(/([a-z0-9])([A-Z])/g, '$1 $2').toLowerCase().split(/[^a-z]+/).filter(Boolean);

/** Whether a value of this name and Solidity type is meant as a point in time: contracts keep those as whole unix seconds. */
export function namesDate(name: string, type: string): boolean {
  const bits = type.match(/^uint(\d*)(\[\d*\])?$/)?.[1];
  if (bits === undefined || (bits !== '' && Number(bits) < 32)) return false;
  const words = wordsOf(name);
  return words.some((word) => ANYWHERE.has(word)) || AT_THE_END.has(words.at(-1) ?? '');
}

/** The value as unix seconds when it lies between 2001 and 2100; null for durations, amounts and everything else. */
export function secondsOf(value: unknown): number | null {
  if (typeof value !== 'string' || !/^\d{10}$/.test(value)) return null;
  const seconds = Number(value);
  return seconds >= FROM && seconds < TO ? seconds : null;
}

/** Unix seconds as the value of a `datetime-local` field, in the browser's time zone. */
export function inputValueOf(seconds: number): string {
  const date = new Date(seconds * 1000);
  return new Date(date.getTime() - date.getTimezoneOffset() * 60_000).toISOString().slice(0, 19);
}
