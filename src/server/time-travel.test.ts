import { describe, expect, it } from 'vitest';
import type { DevControls } from '../core/index.ts';
import { MAX_WAYPOINTS, TimeTravel, WaypointsFull, tokenMatches } from './time-travel.ts';

/** A dev chain in memory: blocks with times, snapshots of the block list. */
function chain(keep = true) {
  let blocks = [{ hash: '0x0', timestamp: 1000 }];
  let snapshots: (typeof blocks)[] = [];
  let run = 0;
  const dev: DevControls = {
    latest: async () => ({ number: BigInt(blocks.length - 1), hash: blocks.at(-1)!.hash, timestamp: blocks.at(-1)!.timestamp }),
    mine: async () => {},
    setTime: async (timestamp) => {
      blocks = [...blocks, { hash: `0x${run}-${blocks.length}`, timestamp }];
    },
    snapshot: async () => {
      snapshots = [...snapshots, blocks];
      return `0x${(snapshots.length - 1).toString(16)}`;
    },
    revert: async (id) => {
      const index = Number(id);
      if (!snapshots[index]) return false;
      blocks = snapshots[index]!;
      snapshots = snapshots.slice(0, index);
      return true;
    },
    setBalance: async () => {},
    accounts: async () => [],
    send: async () => '0x'
  };
  const travel = new TimeTravel(dev, async (number) => blocks[Number(number)]?.hash ?? null, keep);
  const restart = () => {
    run++;
    blocks = [{ hash: `0x${run}-0`, timestamp: 5000 }];
    snapshots = [];
  };
  return { dev, travel, restart, saved: () => snapshots.length, time: async () => (await dev.latest()).timestamp };
}

describe('TimeTravel', () => {
  it('jumps forwards and backwards and keeps a waypoint before each jump', async () => {
    const { travel, time } = chain();

    await travel.jump(1000 + 30 * 86400);
    expect(await time()).toBe(1000 + 30 * 86400);
    await travel.jump(500);
    expect(await time()).toBe(500);

    expect((await travel.waypoints()).map((p) => [p.block, p.timestamp, p.target])).toEqual([
      [0n, 1000, 1000 + 30 * 86400],
      [1n, 1000 + 30 * 86400, 500]
    ]);
  });

  it('goes back to the state before a jump and drops the later waypoints', async () => {
    const { travel, time } = chain();
    const first = (await travel.jump(9000))!;
    await travel.jump(20000);

    expect(await travel.back(first.id)).toBe(true);
    expect(await time()).toBe(1000);
    expect(await travel.waypoints()).toEqual([]);
    expect(await travel.back(first.id)).toBe(false);
  });

  it('keeps at most a fixed number of waypoints; going back frees them again', async () => {
    const { travel, time } = chain();
    const points = [];
    for (let i = 1; i <= MAX_WAYPOINTS; i++) points.push((await travel.jump(1000 + i * 3600))!);

    await expect(travel.jump(99_999)).rejects.toBeInstanceOf(WaypointsFull);
    expect(await time()).toBe(1000 + MAX_WAYPOINTS * 3600);
    expect(await travel.back(points[MAX_WAYPOINTS - 1]!.id)).toBe(true);
    expect(await travel.jump(99_999)).not.toBeNull();
  });

  it('forgets the waypoints of a chain that restarted', async () => {
    const { travel, restart } = chain();
    await travel.jump(9000);
    restart();

    expect(await travel.waypoints()).toEqual([]);
    const fresh = (await travel.jump(7000))!;
    expect((await travel.waypoints()).map((p) => p.id)).toEqual([fresh.id]);
  });

  it('only moves the clock when snapshots are off', async () => {
    const { travel, time, saved } = chain(false);

    expect(await travel.jump(9000)).toBeNull();
    expect(await time()).toBe(9000);
    expect(saved()).toBe(0);
    expect(await travel.waypoints()).toEqual([]);
  });
});

describe('tokenMatches', () => {
  it('accepts only the configured token and nothing without one', () => {
    expect(tokenMatches('s3cret', 's3cret')).toBe(true);
    expect(tokenMatches('s3cret', 's3cre')).toBe(false);
    expect(tokenMatches('s3cret', undefined)).toBe(false);
    expect(tokenMatches(undefined, '')).toBe(false);
  });
});
