import type { LlmMetrics } from "../types/health";

/** Parse llama-server Prometheus `/metrics` text into a compact snapshot. */
export function parsePrometheusMetrics(raw: string): LlmMetrics {
  const gauges: Record<string, number> = {};
  for (const line of raw.split("\n")) {
    const t = line.trim();
    if (!t || t.startsWith("#")) continue;
    const m = t.match(/^([a-zA-Z_:][a-zA-Z0-9_:]*(?:\{[^}]*\})?)\s+([0-9.eE+-]+)/);
    if (!m) continue;
    const key = m[1]!.replace(/\{.*\}$/, "");
    const val = Number(m[2]);
    if (!Number.isFinite(val)) continue;
    gauges[key] = val;
  }

  const predicted = firstMatch(gauges, [
    "llamacpp:tokens_predicted_total",
    "llama_tokens_predicted_total",
    "tokens_predicted_total",
  ]);
  const prompt = firstMatch(gauges, [
    "llamacpp:tokens_evaluated_total",
    "llama_tokens_evaluated_total",
    "tokens_evaluated_total",
  ]);
  const reqs = firstMatch(gauges, [
    "llamacpp:n_requests_processing",
    "llama_n_requests_processing",
    "n_requests_processing",
  ]);

  return {
    raw,
    promptTokensTotal: prompt,
    predictedTokensTotal: predicted,
    requestsTotal: reqs,
    kvCacheTokens: firstMatch(gauges, [
      "llamacpp:kv_cache_tokens",
      "llama_kv_cache_tokens",
      "kv_cache_tokens_count",
    ]),
    gauges,
  };
}

function firstMatch(
  gauges: Record<string, number>,
  keys: string[],
): number | undefined {
  for (const k of keys) {
    if (k in gauges) return gauges[k];
  }
  // fuzzy contains
  for (const [name, val] of Object.entries(gauges)) {
    if (keys.some((k) => name.includes(k.replace(/^llama(cpp)?:/, "")))) {
      return val;
    }
  }
  return undefined;
}
