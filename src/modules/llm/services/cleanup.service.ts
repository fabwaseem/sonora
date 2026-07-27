import type { LLMProvider } from "../types/provider";
import type { LlmUserSettings } from "../types/settings";
import { passesGuards } from "../utils/guards";
import { llmLog } from "../utils/logger";
import { PromptService } from "./prompt.service";

export { passesGuards } from "../utils/guards";

export interface CleanupInput {
  transcript: string;
  language?: string;
  app?: string;
  title?: string;
  knownWords?: string[];
  tone?: string;
}

export interface CleanupOutput {
  text: string;
  usedLlm: boolean;
  model?: string;
  latencyMs?: number;
  error?: string;
}

/**
 * Production cleanup pipeline on top of any LLMProvider.
 * Fail-open: returns original transcript on any LLM failure.
 */
export class CleanupService {
  constructor(
    private provider: LLMProvider,
    private prompts: PromptService,
    private getSettings: () => LlmUserSettings,
  ) {}

  async cleanup(
    input: CleanupInput,
    opts?: { signal?: AbortSignal; model?: string },
  ): Promise<CleanupOutput> {
    const original = (input.transcript || "").trim();
    if (!original) return { text: "", usedLlm: false };

    const settings = this.getSettings();
    const model = (opts?.model || settings.preferredModel || "").trim();
    if (!model) {
      return {
        text: original,
        usedLlm: false,
        error: "no_model_selected",
      };
    }

    const messages = this.prompts.buildCleanup(
      {
        transcript: original,
        language: input.language,
        app: input.app,
        title: input.title,
        knownWords: input.knownWords,
        tone: input.tone,
      },
      {
        globalSystem: settings.systemPrompt,
        customCleanup: settings.customCleanupPrompt,
      },
    );

    try {
      const t0 = performance.now();
      let text = "";
      const req = {
        model,
        messages,
        temperature: settings.temperature,
        top_p: settings.topP,
        max_tokens: settings.maxTokens,
      };

      if (settings.streamingEnabled && this.provider.supportsStreaming()) {
        try {
          for await (const delta of this.provider.stream(req, opts?.signal)) {
            if (delta.content) text += delta.content;
          }
        } catch {
          // WebView CORS can block SSE; fall back to non-stream (Tauri proxy).
          const res = await this.provider.chat(req, opts?.signal);
          text = res.choices[0]?.message.content || "";
        }
      } else {
        const res = await this.provider.chat(req, opts?.signal);
        text = res.choices[0]?.message.content || "";
      }

      text = sanitizeCleanupOutput(text, original);
      if (!text) {
        return { text: original, usedLlm: false, error: "empty_completion" };
      }
      if (!passesGuards(original, text)) {
        return { text: original, usedLlm: false, error: "guard_rejected" };
      }

      const latencyMs = Math.round(performance.now() - t0);
      llmLog({
        level: "info",
        event: "cleanup.ok",
        model,
        durationMs: latencyMs,
        promptChars: original.length,
        completionChars: text.length,
      });
      return { text, usedLlm: true, model, latencyMs };
    } catch (err) {
      const error = err instanceof Error ? err.message : String(err);
      llmLog({
        level: "warn",
        event: "cleanup.fail",
        model,
        error,
      });
      return { text: original, usedLlm: false, model, error };
    }
  }

  /** Async generator of partial cleaned text (streaming UX). */
  async *cleanupStream(
    input: CleanupInput,
    opts?: { signal?: AbortSignal; model?: string },
  ): AsyncGenerator<{ text: string; done: boolean }, CleanupOutput, unknown> {
    const original = (input.transcript || "").trim();
    if (!original) {
      const out = { text: "", usedLlm: false };
      yield { text: "", done: true };
      return out;
    }
    const settings = this.getSettings();
    const model = (opts?.model || settings.preferredModel || "").trim();
    if (!model) {
      yield { text: original, done: true };
      return { text: original, usedLlm: false, error: "no_model_selected" };
    }

    const messages = this.prompts.buildCleanup(
      {
        transcript: original,
        language: input.language,
        app: input.app,
        title: input.title,
        knownWords: input.knownWords,
        tone: input.tone,
      },
      {
        globalSystem: settings.systemPrompt,
        customCleanup: settings.customCleanupPrompt,
      },
    );

    let acc = "";
    try {
      for await (const delta of this.provider.stream(
        {
          model,
          messages,
          temperature: settings.temperature,
          top_p: settings.topP,
          max_tokens: settings.maxTokens,
        },
        opts?.signal,
      )) {
        if (delta.content) {
          acc += delta.content;
          yield { text: acc, done: false };
        }
      }
      const text = sanitizeCleanupOutput(acc, original);
      if (!text || !passesGuards(original, text)) {
        yield { text: original, done: true };
        return { text: original, usedLlm: false, error: "guard_rejected" };
      }
      yield { text, done: true };
      return { text, usedLlm: true, model };
    } catch (err) {
      yield { text: original, done: true };
      return {
        text: original,
        usedLlm: false,
        model,
        error: err instanceof Error ? err.message : String(err),
      };
    }
  }
}

function sanitizeCleanupOutput(raw: string, original: string): string {
  let t = (raw || "").trim();
  // Strip common wrapper quotes / fences.
  if (
    (t.startsWith('"') && t.endsWith('"')) ||
    (t.startsWith("'") && t.endsWith("'"))
  ) {
    t = t.slice(1, -1).trim();
  }
  if (t.startsWith("```") && t.endsWith("```")) {
    t = t.replace(/^```[a-zA-Z]*\n?/, "").replace(/\n?```$/, "").trim();
  }
  // Reject pathological expansion.
  if (t.length > original.length * 2.5 + 80) return "";
  return t;
}
