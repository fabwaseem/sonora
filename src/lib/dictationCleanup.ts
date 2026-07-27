/**
 * Dictation transcript cleanup — orchestrates Sonora's LLM module.
 * Runtime is llama.cpp server (OpenAI-compatible). No Ollama.
 */

import { getLlmService } from "@/modules/llm";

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
 * Optional LLM polish via llama.cpp. Returns original text on any failure
 * so dictation never blocks on a missing server/model.
 */
export async function cleanupTranscript(
  ctx: CleanupContext,
  opts: {
    enabled: boolean;
    /** @deprecated unused — kept for call-site compatibility */
    backendUrl?: string;
    /** Override model id for this call */
    model?: string;
    signal?: AbortSignal;
  },
): Promise<CleanupResult> {
  const original = (ctx.transcript || "").trim();
  if (!original) return { text: "", usedLlm: false };
  if (!opts.enabled) return { text: original, usedLlm: false };

  const llm = getLlmService();
  const out = await llm.cleanupTranscript(
    {
      transcript: original,
      language: ctx.language,
      app: ctx.app,
      title: ctx.title,
      knownWords: ctx.knownWords,
      tone: ctx.tone,
    },
    { signal: opts.signal, model: opts.model },
  );
  return {
    text: out.text || original,
    usedLlm: out.usedLlm,
    model: out.model,
    error: out.error,
  };
}

/** Probe llama.cpp health + optional tiny cleanup. */
export async function probeLlm(): Promise<{ ok: boolean; message: string }> {
  const llm = getLlmService();
  const health = await llm.health.refresh();
  if (!health.online) {
    return {
      ok: false,
      message:
        health.error ||
        `llama.cpp offline at ${llm.getSettings().serverUrl} — start llama-server`,
    };
  }
  const model =
    llm.getSettings().preferredModel || health.models[0]?.id || "";
  if (!model) {
    return {
      ok: true,
      message: `llama.cpp online · ${health.models.length} model(s) — select one`,
    };
  }
  if (!llm.getSettings().preferredModel && model) {
    llm.updateSettings({ preferredModel: model });
  }
  const res = await cleanupTranscript(
    { transcript: "um hello world" },
    { enabled: true, model },
  );
  if (res.usedLlm) {
    return {
      ok: true,
      message: `llama.cpp OK · ${res.model || model} · ${health.latencyMs ?? "?"}ms`,
    };
  }
  return {
    ok: false,
    message: res.error || "Cleanup probe failed (is a model loaded in the router?)",
  };
}

/** @deprecated use probeLlm */
export const probeOllama = async (
  _backendUrl?: string,
  _ollamaUrl?: string,
  _model?: string,
) => probeLlm();
