/**
 * llama.cpp server provider — OpenAI-compatible HTTP only.
 * Sonora never loads GGUF files; Router Mode autoloads on chat with model id.
 */

import type {
  ChatRequest,
  ChatResponse,
  ChatStreamDelta,
  EmbeddingRequest,
  EmbeddingResponse,
  LlmModelInfo,
} from "../types/chat";
import type { LlmHealthSnapshot } from "../types/health";
import type { LLMProvider } from "../types/provider";
import type { LlmUserSettings } from "../types/settings";
import { LlmError } from "../types/errors";
import { assertOk, llmHttp, llmHttpFetch } from "../utils/http";
import { llmLog } from "../utils/logger";
import { parsePrometheusMetrics } from "../utils/metrics";
import { withRetries } from "../utils/retry";
import { parseSseJsonStream } from "../utils/sse";

export class LlamaCppProvider implements LLMProvider {
  readonly id = "llamacpp";
  readonly displayName = "llama.cpp";

  private settings: LlmUserSettings;

  constructor(settings: LlmUserSettings) {
    this.settings = settings;
  }

  updateSettings(settings: LlmUserSettings): void {
    this.settings = settings;
  }

  async initialize(): Promise<void> {
    const snap = await this.health();
    if (!snap.online) {
      throw new LlmError(
        "server_unavailable",
        snap.error || "llama.cpp server is offline",
        { retryable: true },
      );
    }
  }

  supportsStreaming(): boolean {
    return true;
  }
  supportsVision(): boolean {
    return false;
  }
  supportsJson(): boolean {
    return true;
  }
  supportsToolCalling(): boolean {
    return true;
  }
  supportsGrammar(): boolean {
    return true;
  }
  supportsEmbeddings(): boolean {
    return true;
  }

  async health(): Promise<LlmHealthSnapshot> {
    const checkedAt = new Date().toISOString();
    const t0 = performance.now();
    try {
      // Prefer /v1/models as the liveness + discovery signal (Router Mode).
      const models = await this.listModels();
      const latencyMs = Math.round(performance.now() - t0);
      let metrics;
      try {
        const m = await llmHttp({
          baseUrl: this.settings.serverUrl,
          path: "/metrics",
          timeoutMs: 4_000,
        });
        if (m.ok) metrics = parsePrometheusMetrics(m.text);
      } catch {
        /* metrics optional */
      }

      let version: string | undefined;
      try {
        const props = await llmHttp({
          baseUrl: this.settings.serverUrl,
          path: "/props",
          timeoutMs: 3_000,
        });
        if (props.ok) {
          const j = props.json<Record<string, unknown>>();
          version =
            (j["version"] as string) ||
            (j["build_info"] as string) ||
            undefined;
        }
      } catch {
        /* optional */
      }

      return {
        online: true,
        checkedAt,
        latencyMs,
        version,
        models,
        currentModel: this.settings.preferredModel || models[0]?.id || null,
        metrics,
      };
    } catch (err) {
      return {
        online: false,
        checkedAt,
        models: [],
        currentModel: this.settings.preferredModel || null,
        error: err instanceof Error ? err.message : String(err),
      };
    }
  }

  async listModels(signal?: AbortSignal): Promise<LlmModelInfo[]> {
    const res = await withRetries(
      () =>
        llmHttp({
          baseUrl: this.settings.serverUrl,
          path: "/v1/models",
          signal,
          timeoutMs: Math.min(15_000, this.settings.requestTimeoutMs),
        }),
      { maxRetries: this.settings.maxRetries, signal, label: "listModels" },
    );
    assertOk(res, "listModels");
    const data = res.json<{ data?: Array<Record<string, unknown>> }>();
    const list = Array.isArray(data.data) ? data.data : [];
    return list
      .map((m) => ({
        id: String(m.id || ""),
        object: m.object != null ? String(m.object) : undefined,
        owned_by: m.owned_by != null ? String(m.owned_by) : undefined,
        raw: m,
      }))
      .filter((m) => m.id);
  }

  async loadModel(modelId: string, signal?: AbortSignal): Promise<void> {
    // Router Mode: a tiny chat completion triggers autoload.
    await this.chat(
      {
        model: modelId,
        messages: [{ role: "user", content: "ping" }],
        max_tokens: 1,
        temperature: 0,
      },
      signal,
    );
  }

  async unloadModel(_modelId: string, _signal?: AbortSignal): Promise<void> {
    // Official OpenAI-compat surface has no portable unload; Router may
    // idle-evict. Intentionally a documented no-op.
    return;
  }

  async chat(req: ChatRequest, signal?: AbortSignal): Promise<ChatResponse> {
    const model = req.model || this.settings.preferredModel;
    if (!model) {
      throw new LlmError("model_missing", "No model selected", {
        retryable: false,
      });
    }
    const body = this.toChatBody(req, model, false);
    const t0 = performance.now();
    const res = await withRetries(
      () =>
        llmHttp({
          baseUrl: this.settings.serverUrl,
          path: "/v1/chat/completions",
          method: "POST",
          body,
          signal,
          timeoutMs: this.settings.requestTimeoutMs,
        }),
      { maxRetries: this.settings.maxRetries, signal, label: "chat" },
    );
    assertOk(res, "chat");
    const data = res.json<{
      id?: string;
      model?: string;
      choices?: Array<{
        index?: number;
        message?: { role?: string; content?: string };
        finish_reason?: string | null;
      }>;
      usage?: {
        prompt_tokens?: number;
        completion_tokens?: number;
        total_tokens?: number;
      };
    }>();

    const latencyMs = Math.round(performance.now() - t0);
    const content = data.choices?.[0]?.message?.content || "";
    llmLog({
      level: "info",
      event: "chat.complete",
      model,
      durationMs: latencyMs,
      promptChars: JSON.stringify(req.messages).length,
      completionChars: content.length,
    });

    return {
      id: data.id,
      model: data.model || model,
      choices: (data.choices || []).map((c, i) => ({
        index: c.index ?? i,
        message: {
          role: (c.message?.role as "assistant") || "assistant",
          content: c.message?.content || "",
        },
        finish_reason: c.finish_reason,
      })),
      usage: data.usage,
      latencyMs,
    };
  }

  async *stream(
    req: ChatRequest,
    signal?: AbortSignal,
  ): AsyncGenerator<ChatStreamDelta, void, unknown> {
    const model = req.model || this.settings.preferredModel;
    if (!model) {
      throw new LlmError("model_missing", "No model selected", {
        retryable: false,
      });
    }
    const body = this.toChatBody(req, model, true);
    const t0 = performance.now();
    let firstTokenMs: number | undefined;
    let acc = "";

    const res = await llmHttpFetch({
      baseUrl: this.settings.serverUrl,
      path: "/v1/chat/completions",
      method: "POST",
      body,
      signal,
      timeoutMs: this.settings.requestTimeoutMs,
      stream: true,
    });
    if (!res.ok) {
      assertOk(
        { ...res, text: await readStreamError(res.bodyStream) },
        "stream",
      );
    }
    if (!res.bodyStream) {
      throw new LlmError("invalid_response", "No SSE body from llama-server");
    }

    for await (const chunk of parseSseJsonStream(res.bodyStream, signal)) {
      const c = chunk as {
        model?: string;
        choices?: Array<{
          delta?: { content?: string };
          finish_reason?: string | null;
        }>;
      };
      const delta = c.choices?.[0]?.delta?.content || "";
      const finish = c.choices?.[0]?.finish_reason;
      if (delta) {
        if (firstTokenMs == null) {
          firstTokenMs = Math.round(performance.now() - t0);
        }
        acc += delta;
        yield {
          content: delta,
          model: c.model || model,
          done: false,
          finish_reason: finish,
        };
      }
      if (finish) {
        yield {
          content: "",
          model: c.model || model,
          done: true,
          finish_reason: finish,
        };
      }
    }

    llmLog({
      level: "info",
      event: "chat.stream_complete",
      model,
      durationMs: Math.round(performance.now() - t0),
      firstTokenMs,
      completionChars: acc.length,
    });
  }

  async embeddings(
    req: EmbeddingRequest,
    signal?: AbortSignal,
  ): Promise<EmbeddingResponse> {
    const model = req.model || this.settings.preferredModel;
    if (!model) {
      throw new LlmError("model_missing", "No model selected", {
        retryable: false,
      });
    }
    const t0 = performance.now();
    const res = await llmHttp({
      baseUrl: this.settings.serverUrl,
      path: "/v1/embeddings",
      method: "POST",
      body: { model, input: req.input },
      signal,
      timeoutMs: this.settings.requestTimeoutMs,
    });
    assertOk(res, "embeddings");
    const data = res.json<{
      model?: string;
      data?: Array<{ embedding?: number[] }>;
    }>();
    return {
      model: data.model || model,
      embeddings: (data.data || []).map((d) => d.embedding || []),
      latencyMs: Math.round(performance.now() - t0),
    };
  }

  private toChatBody(req: ChatRequest, model: string, stream: boolean) {
    return {
      model,
      messages: req.messages,
      temperature: req.temperature ?? this.settings.temperature,
      top_p: req.top_p ?? this.settings.topP,
      max_tokens: req.max_tokens ?? this.settings.maxTokens,
      stream,
      ...(req.response_format ? { response_format: req.response_format } : {}),
      ...(req.stop ? { stop: req.stop } : {}),
      ...(req.extra || {}),
    };
  }
}

async function readStreamError(
  stream: ReadableStream<Uint8Array> | null | undefined,
): Promise<string> {
  if (!stream) return "";
  try {
    const reader = stream.getReader();
    const { value } = await reader.read();
    reader.releaseLock();
    return value ? new TextDecoder().decode(value) : "";
  } catch {
    return "";
  }
}
