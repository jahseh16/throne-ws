import type { WsServerMessage } from "@throne/shared";

/** In-process pub/sub between the simulation (dialogue) and the WebSocket clients. */
export class Hub {
  private readonly subs = new Set<(m: WsServerMessage) => void>();

  subscribe(fn: (m: WsServerMessage) => void): () => void {
    this.subs.add(fn);
    return () => this.subs.delete(fn);
  }

  publish(m: WsServerMessage): void {
    for (const fn of this.subs) {
      try {
        fn(m);
      } catch {
        /* one broken client must not affect the others */
      }
    }
  }
}
