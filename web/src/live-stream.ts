/** What happens on a chain, as the server sends it; `open` also after a lost connection. */
export type LiveEvent = 'open' | 'error' | 'blocks' | 'verified' | 'reset';
type Listeners = Partial<Record<LiveEvent, (data: string) => void>>;

const EVENTS: readonly LiveEvent[] = ['open', 'error', 'blocks', 'verified', 'reset'];

/**
 * One connection per chain for the whole page. A browser allows six to a server without HTTP/2, and
 * each open tab would hold one, so a hidden tab lets go of it and connects again when it is shown.
 */
class LiveStream {
  private readonly url: string;
  private readonly listeners = new Set<Listeners>();
  private source: EventSource | null = null;

  constructor(url: string) {
    this.url = url;
  }

  private readonly follow = () => {
    const wanted = this.listeners.size > 0 && !document.hidden;
    if (wanted && !this.source) {
      const source = new EventSource(this.url);
      for (const event of EVENTS) {
        source.addEventListener(event, (message) => {
          const data = message instanceof MessageEvent ? String(message.data) : '';
          for (const listener of [...this.listeners]) listener[event]?.(data);
        });
      }
      this.source = source;
    } else if (!wanted && this.source) {
      this.source.close();
      this.source = null;
    }
  };

  listen(listeners: Listeners): () => void {
    if (this.listeners.size === 0) document.addEventListener('visibilitychange', this.follow);
    this.listeners.add(listeners);
    this.follow();
    return () => {
      this.listeners.delete(listeners);
      if (this.listeners.size === 0) document.removeEventListener('visibilitychange', this.follow);
      this.follow();
    };
  }
}

const streams = new Map<string, LiveStream>();

/** Calls the listeners while the page is visible; load what was missed on `open`. Returns how to stop. */
export function listen(chainId: string, listeners: Listeners): () => void {
  const stream = streams.get(chainId) ?? new LiveStream(`/api/chains/${chainId}/stream`);
  streams.set(chainId, stream);
  return stream.listen(listeners);
}
