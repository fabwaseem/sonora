import type { BenchmarkResult, BenchmarkSample } from "../types/health";
import type { LLMProvider } from "../types/provider";
import type { LlmUserSettings } from "../types/settings";

const DEFAULT_PROMPT =
  "Clean this transcript: um hello there this is a quick benchmark of the local language model.";

export class BenchmarkService {
  constructor(
    private provider: LLMProvider,
    private getSettings: () => LlmUserSettings,
  ) {}

  async run(opts?: {
    runs?: number;
    model?: string;
    prompt?: string;
    signal?: AbortSignal;
  }): Promise<BenchmarkResult> {
    const settings = this.getSettings();
    const model = (opts?.model || settings.preferredModel || "").trim();
    if (!model) {
      throw new Error("Select a model before benchmarking");
    }
    const runs = Math.min(10, Math.max(1, opts?.runs ?? 3));
    const prompt = opts?.prompt || DEFAULT_PROMPT;
    const samples: BenchmarkSample[] = [];

    for (let i = 0; i < runs; i++) {
      if (opts?.signal?.aborted) break;
      const t0 = performance.now();
      let firstTokenMs = 0;
      let completion = "";
      let sawToken = false;

      if (this.provider.supportsStreaming()) {
        for await (const delta of this.provider.stream(
          {
            model,
            messages: [
              {
                role: "system",
                content: "Reply with a short cleaned sentence only.",
              },
              { role: "user", content: prompt },
            ],
            max_tokens: 64,
            temperature: 0.1,
          },
          opts?.signal,
        )) {
          if (delta.content && !sawToken) {
            firstTokenMs = Math.round(performance.now() - t0);
            sawToken = true;
          }
          if (delta.content) completion += delta.content;
        }
      } else {
        const res = await this.provider.chat(
          {
            model,
            messages: [
              {
                role: "system",
                content: "Reply with a short cleaned sentence only.",
              },
              { role: "user", content: prompt },
            ],
            max_tokens: 64,
            temperature: 0.1,
          },
          opts?.signal,
        );
        completion = res.choices[0]?.message.content || "";
        firstTokenMs = res.latencyMs;
      }

      const totalMs = Math.round(performance.now() - t0);
      const completionTokens = Math.max(1, Math.round(completion.length / 4));
      samples.push({
        run: i + 1,
        firstTokenMs: firstTokenMs || totalMs,
        totalMs,
        completionTokens,
        tokensPerSecond: completionTokens / Math.max(0.001, totalMs / 1000),
        model,
      });
    }

    const avg = (xs: number[]) =>
      xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : 0;

    return {
      model,
      runs: samples.length,
      samples,
      avgFirstTokenMs: avg(samples.map((s) => s.firstTokenMs)),
      avgTotalMs: avg(samples.map((s) => s.totalMs)),
      avgTokensPerSecond: avg(samples.map((s) => s.tokensPerSecond)),
      promptChars: prompt.length,
      checkedAt: new Date().toISOString(),
    };
  }
}
