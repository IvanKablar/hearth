import { timingSafeEqual } from 'node:crypto';
import type { DevControls } from '../core/index.ts';

/** The chain right before a time jump, to go back to. */
export interface Waypoint {
  /** The node's snapshot id. */
  readonly id: string;
  readonly block: bigint;
  /** Hash of that block; a restarted chain has another one there, so the snapshot no longer belongs to it. */
  readonly hash: string;
  /** Chain time before the jump, unix seconds. */
  readonly timestamp: number;
  /** Where the jump went, unix seconds. */
  readonly target: number;
}

/** Waypoints kept at most: the node holds each saved state in its memory until it restarts. */
export const MAX_WAYPOINTS = 10;

/** A jump that would save one waypoint more than Hearth keeps. */
export class WaypointsFull extends Error {}

/**
 * Time jumps on a dev chain, forwards and backwards. Before each jump the whole state is saved,
 * so every jump can be undone: going back to a waypoint restores state, blocks and time as they were
 * and drops the later waypoints. Without `snapshots` jumps only move the clock and leave no waypoint:
 * the node keeps every saved state in memory.
 */
export class TimeTravel {
  readonly snapshots: boolean;
  private readonly dev: DevControls;
  private readonly blockHash: (number: bigint) => Promise<string | null>;
  private points: Waypoint[] = [];

  constructor(dev: DevControls, blockHash: (number: bigint) => Promise<string | null>, snapshots = true) {
    this.dev = dev;
    this.blockHash = blockHash;
    this.snapshots = snapshots;
  }

  /** The waypoints still on the chain, oldest first; those of a chain that restarted are dropped. */
  async waypoints(): Promise<readonly Waypoint[]> {
    const valid: Waypoint[] = [];
    for (const point of this.points) {
      if ((await this.blockHash(point.block).catch(() => null)) !== point.hash) break;
      valid.push(point);
    }
    this.points = valid;
    return valid;
  }

  async jump(target: number): Promise<Waypoint | null> {
    if (!this.snapshots) {
      await this.dev.setTime(target);
      return null;
    }
    if ((await this.waypoints()).length >= MAX_WAYPOINTS) {
      throw new WaypointsFull(`${MAX_WAYPOINTS} waypoints are saved, the most Hearth keeps, as the node holds each in its memory; go back to one first`);
    }
    const before = await this.dev.latest();
    const id = await this.dev.snapshot();
    await this.dev.setTime(target);
    const point = { id, block: before.number, hash: before.hash, timestamp: before.timestamp, target };
    this.points = [...(await this.waypoints()).filter((p) => p.id !== id), point];
    return point;
  }

  /** Back to the chain as it was before that jump. False when the waypoint is unknown or the node refuses. */
  async back(id: string): Promise<boolean> {
    const points = await this.waypoints();
    const index = points.findIndex((point) => point.id === id);
    if (index < 0) return false;
    const done = await this.dev.revert(id);
    // The node drops this snapshot and every later one, whether or not it went back.
    this.points = points.slice(0, index);
    return done;
  }
}

/** Whether the given token is the configured one; compared in constant time. No token configured: never. */
export function tokenMatches(expected: string | undefined, given: string | undefined): boolean {
  if (!expected || !given) return false;
  const [a, b] = [Buffer.from(expected), Buffer.from(given)];
  return a.length === b.length && timingSafeEqual(a, b);
}
