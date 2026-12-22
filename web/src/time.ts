/** Unix seconds as date and time, in the browser's language and time zone. */
export const time = (seconds: number) => new Date(seconds * 1000).toLocaleString();

/** Only the time of day where the date is the same as that of `today`, otherwise both. */
export function shortTime(seconds: number, today: number): string {
  const [date, reference] = [new Date(seconds * 1000), new Date(today * 1000)];
  return date.toDateString() === reference.toDateString() ? date.toLocaleTimeString() : date.toLocaleString();
}

const UNITS = [
  { seconds: 365 * 86_400, name: 'year' },
  { seconds: 86_400, name: 'day' },
  { seconds: 3600, name: 'hour' },
  { seconds: 60, name: 'minute' }
];

/** A length of time in its largest fitting unit, e.g. `30 days`. */
export function duration(seconds: number): string {
  const unit = UNITS.find((u) => seconds >= u.seconds) ?? { seconds: 1, name: 'second' };
  const count = Math.round(seconds / unit.seconds);
  return `${count} ${unit.name}${count === 1 ? '' : 's'}`;
}

/** Differences below this are the usual wait for the next block. */
const NEAR = 120;

/** How a chain's latest block stands to this computer's clock; null when they are close. */
export function clockNote(blockTime: number, now: number): string | null {
  if (blockTime - now > NEAR) return `${duration(blockTime - now)} ahead`;
  if (now - blockTime > NEAR) return `${duration(now - blockTime)} ago`;
  return null;
}
