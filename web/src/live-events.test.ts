import { describe, expect, it } from 'vitest';
import type { ChainEventPage } from './api.ts';
import { withNewest } from './live-events.ts';

const log = (block: number, name: string | null = null): ChainEventPage['logs'][number] => ({
  blockNumber: String(block), index: 0, transactionHash: `0x${block}`, address: '0xa', topics: [], data: '0x', timestamp: block,
  decoded: name ? { name, signature: `${name}()`, args: [] } : null
});
const page = (logs: ChainEventPage['logs'], next: string | null = null): ChainEventPage => ({ logs, next, emitters: [] });
const blocks = (shown: ChainEventPage) => shown.logs.map((l) => Number(l.blockNumber));

describe('live events', () => {
  it('puts new events before the shown ones and keeps the older ones that were loaded', () => {
    const merged = withNewest(page([log(4), log(3), log(2), log(1)], '1-0'), page([log(5), log(4), log(3)], '3-0'));

    expect(blocks(merged)).toEqual([5, 4, 3, 2, 1]);
    expect(merged.next).toBe('1-0');
  });

  it('takes over names that became known', () => {
    expect(withNewest(page([log(1)]), page([log(1, 'Opened')])).logs[0]!.decoded?.name).toBe('Opened');
  });

  it('shows only the new page when events were missed in between or the chain started again', () => {
    expect(withNewest(page([log(2), log(1)], null), page([log(9), log(8)], '8-0'))).toEqual(page([log(9), log(8)], '8-0'));
    expect(withNewest(page([log(2), log(1)], '1-0'), page([]))).toEqual(page([]));
    expect(withNewest(null, page([log(1)]))).toEqual(page([log(1)]));
  });
});
