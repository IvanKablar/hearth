import type { ChainEventPage } from './api.ts';

type Row = ChainEventPage['logs'][number];

export const keyOf = (log: Row) => `${log.blockNumber}-${log.index}-${log.transactionHash}`;

/**
 * The newest page put before what is already shown. The new rows win, because an event may have got its name
 * meanwhile. Without a common row events were missed in between; then only the new page is shown, and what
 * follows is loaded from its end.
 */
export function withNewest(shown: ChainEventPage | null, newest: ChainEventPage): ChainEventPage {
  const keys = new Set(newest.logs.map(keyOf));
  const first = shown?.logs[0];
  if (!shown || !first || !keys.has(keyOf(first))) return newest;
  const older = shown.logs.filter((log) => !keys.has(keyOf(log)));
  return older.length === 0 ? newest : { ...newest, logs: [...newest.logs, ...older], next: shown.next };
}
