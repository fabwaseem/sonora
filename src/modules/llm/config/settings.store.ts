import {
  DEFAULT_LLM_SETTINGS,
  type LlmUserSettings,
} from "../types/settings";

const KEY = "vs.llm.settings";

function clamp(n: number, lo: number, hi: number): number {
  return Math.min(hi, Math.max(lo, n));
}

export function readLlmSettings(): LlmUserSettings {
  try {
    migrateLegacyOllamaPrefs();
    const raw = localStorage.getItem(KEY);
    if (!raw) return { ...DEFAULT_LLM_SETTINGS };
    const parsed = JSON.parse(raw) as Partial<LlmUserSettings>;
    return normalizeLlmSettings({ ...DEFAULT_LLM_SETTINGS, ...parsed });
  } catch {
    return { ...DEFAULT_LLM_SETTINGS };
  }
}

/** One-time move from old dictation Ollama fields → llama.cpp settings. */
function migrateLegacyOllamaPrefs(): void {
  try {
    if (localStorage.getItem(KEY)) return;
    const dictRaw = localStorage.getItem("vs.dictation.prefs");
    if (!dictRaw) return;
    const dict = JSON.parse(dictRaw) as {
      ollamaUrl?: string;
      ollamaModel?: string;
    };
    const url = (dict.ollamaUrl || "").trim();
    // Skip classic Ollama default — user must point at llama-server.
    const serverUrl =
      url && !/11434/.test(url) ? url : DEFAULT_LLM_SETTINGS.serverUrl;
    const preferredModel = (dict.ollamaModel || "").trim();
    writeLlmSettings(
      normalizeLlmSettings({
        ...DEFAULT_LLM_SETTINGS,
        serverUrl,
        preferredModel: /qwen2\.5:3b/i.test(preferredModel)
          ? ""
          : preferredModel,
      }),
    );
  } catch {
    /* ignore */
  }
}

export function writeLlmSettings(next: LlmUserSettings): void {
  try {
    localStorage.setItem(KEY, JSON.stringify(normalizeLlmSettings(next)));
  } catch {
    /* quota */
  }
}

export function patchLlmSettings(
  patch: Partial<LlmUserSettings>,
): LlmUserSettings {
  const next = normalizeLlmSettings({ ...readLlmSettings(), ...patch });
  writeLlmSettings(next);
  return next;
}

export function normalizeLlmSettings(s: LlmUserSettings): LlmUserSettings {
  return {
    serverUrl: (s.serverUrl || DEFAULT_LLM_SETTINGS.serverUrl).replace(
      /\/$/,
      "",
    ),
    preferredModel: (s.preferredModel || "").trim(),
    temperature: clamp(Number(s.temperature) || 0.2, 0, 2),
    topP: clamp(Number(s.topP) || 0.9, 0, 1),
    maxTokens: clamp(Math.round(Number(s.maxTokens) || 1024), 16, 128_000),
    contextLength: clamp(
      Math.round(Number(s.contextLength) || 8192),
      512,
      256_000,
    ),
    streamingEnabled: Boolean(s.streamingEnabled),
    systemPrompt: String(s.systemPrompt || ""),
    customCleanupPrompt: String(s.customCleanupPrompt || ""),
    requestTimeoutMs: clamp(
      Math.round(Number(s.requestTimeoutMs) || 60_000),
      5_000,
      600_000,
    ),
    maxRetries: clamp(Math.round(Number(s.maxRetries) || 2), 0, 5),
  };
}
