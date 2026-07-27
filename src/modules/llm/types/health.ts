import type { LlmModelInfo } from "./chat";

export interface LlmHealthSnapshot {
  online: boolean;
  /** ISO timestamp of this sample. */
  checkedAt: string;
  latencyMs?: number;
  version?: string;
  models: LlmModelInfo[];
  /** Best-effort loaded/active model id from router metadata. */
  currentModel?: string | null;
  /** Parsed `/metrics` (Prometheus text) when available. */
  metrics?: LlmMetrics;
  error?: string;
}

export interface LlmMetrics {
  /** Raw prometheus body for advanced dashboards. */
  raw?: string;
  tokensPerSecond?: number;
  promptTokensTotal?: number;
  predictedTokensTotal?: number;
  requestsTotal?: number;
  /** KV / context hints when exported by llama-server. */
  kvCacheTokens?: number;
  /** Extra numeric gauges discovered in /metrics. */
  gauges: Record<string, number>;
}

export interface BenchmarkSample {
  run: number;
  firstTokenMs: number;
  totalMs: number;
  completionTokens: number;
  tokensPerSecond: number;
  model: string;
}

export interface BenchmarkResult {
  model: string;
  runs: number;
  samples: BenchmarkSample[];
  avgFirstTokenMs: number;
  avgTotalMs: number;
  avgTokensPerSecond: number;
  promptChars: number;
  checkedAt: string;
}
