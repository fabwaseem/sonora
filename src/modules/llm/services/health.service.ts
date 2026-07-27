import type { LlmHealthSnapshot } from "../types/health";
import type { LLMProvider } from "../types/provider";

/**
 * Periodic health monitor for llama.cpp (or any provider).
 * Does not manage processes — only polls HTTP surfaces.
 */
export class HealthService {
  private timer: number | null = null;
  private latest: LlmHealthSnapshot | null = null;
  private listeners = new Set<(s: LlmHealthSnapshot) => void>();

  constructor(
    private provider: LLMProvider,
    private intervalMs = 10_000,
  ) {}

  getSnapshot(): LlmHealthSnapshot | null {
    return this.latest;
  }

  subscribe(fn: (s: LlmHealthSnapshot) => void): () => void {
    this.listeners.add(fn);
    if (this.latest) fn(this.latest);
    return () => this.listeners.delete(fn);
  }

  start(): void {
    if (this.timer != null) return;
    void this.tick();
    this.timer = window.setInterval(() => void this.tick(), this.intervalMs);
  }

  stop(): void {
    if (this.timer != null) {
      window.clearInterval(this.timer);
      this.timer = null;
    }
  }

  async refresh(): Promise<LlmHealthSnapshot> {
    return this.tick();
  }

  private async tick(): Promise<LlmHealthSnapshot> {
    const snap = await this.provider.health();
    this.latest = snap;
    for (const fn of this.listeners) {
      try {
        fn(snap);
      } catch {
        /* ignore */
      }
    }
    return snap;
  }
}
