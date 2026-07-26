/**
 * LLM transcript cleanup for premium dictation polish.
 * Prompt design adapted from OpenWhispr cleanupPrompt; prefers Sonora's
 * `/api/asr/dictate/cleanup` (server → Ollama) to avoid webview CORS.
 */

import { apiFetch } from "@/lib/apiAccess";

export type CleanupContext = {
  transcript: string;
  language?: string;
  app?: string;
  title?: string;
  knownWords?: string[];
  tone?: string;
};

export type CleanupResult = {
  text: string;
  usedLlm: boolean;
  model?: string;
  error?: string;
};

/** Pull technical-looking tokens from a window title for the dictionary. */
export function extractContextWords(title: string, exe = ""): string[] {
  const raw = `${title} ${exe}`.trim();
  if (!raw) return [];
  const out = new Set<string>();
  const re =
    /\b(?:[A-Z][a-z0-9]+(?:[A-Z][a-z0-9]+)+|[A-Za-z][\w.-]{1,32}|[A-Z]{2,}(?:\d+)?)\b/g;
  for (const m of raw.matchAll(re)) {
    const w = m[0]!;
    if (w.length < 2 || w.length > 40) continue;
    if (
      /^(untitled|document|window|chrome|edge|firefox|explorer|file|edit|view|help)$/i.test(
        w,
      )
    ) {
      continue;
    }
    out.add(w);
  }
  return [...out].slice(0, 40);
}

/**
 * Optional LLM polish. Returns original text on any failure so dictation
 * never blocks on a missing model.
 */
export async function cleanupTranscript(
  ctx: CleanupContext,
  opts: {
    enabled: boolean;
    backendUrl: string;
    ollamaUrl?: string;
    model?: string;
    signal?: AbortSignal;
  },
): Promise<CleanupResult> {
  const original = (ctx.transcript || "").trim();
  if (!original) return { text: "", usedLlm: false };
  if (!opts.enabled) return { text: original, usedLlm: false };

  const base = (opts.backendUrl || "").replace(/\/$/, "");
  const cleanupUrl = base
    ? `${base}/api/asr/dictate/cleanup`
    : "/api/asr/dictate/cleanup";
  try {
    const res = await apiFetch(cleanupUrl, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        transcript: original,
        language: ctx.language || null,
        app: ctx.app || null,
        title: ctx.title || null,
        tone: ctx.tone || null,
        known_words: ctx.knownWords || [],
        ollama_url: opts.ollamaUrl || "http://127.0.0.1:11434",
        model: (opts.model || "").trim() || "qwen2.5:3b",
      }),
      signal: opts.signal,
    });
    if (!res.ok) {
      return {
        text: original,
        usedLlm: false,
        error: `cleanup_http_${res.status}`,
      };
    }
    const data = (await res.json()) as {
      text?: string;
      used_llm?: boolean;
      model?: string;
      error?: string;
    };
    const text = (data.text || "").trim();
    if (!text) return { text: original, usedLlm: false };
    if (text.length > original.length * 2.5 + 80) {
      return { text: original, usedLlm: false, error: "cleanup_expanded" };
    }
    return {
      text,
      usedLlm: Boolean(data.used_llm),
      model: data.model,
      error: data.error,
    };
  } catch (err) {
    return {
      text: original,
      usedLlm: false,
      error: err instanceof Error ? err.message : String(err),
    };
  }
}

/** Probe whether Ollama is reachable via the backend cleanup path. */
export async function probeOllama(
  backendUrl: string,
  ollamaUrl = "http://127.0.0.1:11434",
  model = "qwen2.5:3b",
): Promise<{ ok: boolean; message: string }> {
  try {
    const res = await cleanupTranscript(
      { transcript: "hello world" },
      {
        enabled: true,
        backendUrl,
        ollamaUrl,
        model,
      },
    );
    if (res.usedLlm) {
      return { ok: true, message: `Ollama OK · model ${res.model || model}` };
    }
    return {
      ok: false,
      message: res.error || "Ollama did not process the test (is it running?)",
    };
  } catch (err) {
    return {
      ok: false,
      message: err instanceof Error ? err.message : String(err),
    };
  }
}
