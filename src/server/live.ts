import type { ChainEvent } from '../core/index.ts';

type Listener = (event: ChainEvent) => void;

/** Passes indexer events to the open live connections. */
export class LiveHub {
  private readonly listeners = new Set<Listener>();

  publish(event: ChainEvent): void {
    for (const listener of this.listeners) listener(event);
  }

  /** Registers a listener; the returned function removes it again. */
  subscribe(listener: Listener): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }
}
