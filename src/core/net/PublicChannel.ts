/** Public payloads only. Never forward arbitrary game events or account details. */
export type PublicEvent =
    | { kind: 'news'; text: string }
    | { kind: 'arrival'; name: string };

/** One transient channel per realm. Delivery must never interrupt a game action. */
export class PublicChannel {
    private listeners = new Set<(event: PublicEvent) => void>();

    subscribe(listener: (event: PublicEvent) => void): () => void {
        this.listeners.add(listener);
        return () => this.listeners.delete(listener);
    }

    publish(event: PublicEvent): void {
        for (const listener of this.listeners) {
            try { listener(event); } catch { /* Isolate failed transports. */ }
        }
    }
}
