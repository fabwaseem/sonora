/**
 * HTTP transport for llama-server.
 * Prefers Tauri reqwest proxy (avoids WebView CORS flakes), falls back to fetch.
 */

import { invoke } from "@tauri-apps/api/core";
import { LlmError, toLlmError } from "../types/errors";

export interface HttpRequestOpts {
  baseUrl: string;
  path: string;
  method?: "GET" | "POST" | "DELETE";
  body?: unknown;
  signal?: AbortSignal;
  timeoutMs?: number;
  headers?: Record<string, string>;
  /** When true, expect SSE / text stream. */
  stream?: boolean;
}

export interface HttpResponse {
  status: number;
  ok: boolean;
  headers: Record<string, string>;
  text: string;
  json<T = unknown>(): T;
}

interface ProxyResult {
  status: number;
  headers: Record<string, string>;
  body: string;
}

function joinUrl(base: string, path: string): string {
  const b = base.replace(/\/$/, "");
  const p = path.startsWith("/") ? path : `/${path}`;
  // Dev convenience: same-origin Vite proxy
  try {
    if (
      typeof window !== "undefined" &&
      window.location.port === "1420" &&
      /127\.0\.0\.1:8080|localhost:8080/i.test(b)
    ) {
      return `/llama${p}`;
    }
  } catch {
    /* ignore */
  }
  return `${b}${p}`;
}

async function viaTauriProxy(opts: HttpRequestOpts): Promise<HttpResponse | null> {
  try {
    const res = await invoke<ProxyResult>("llm_http_proxy", {
      baseUrl: opts.baseUrl.replace(/\/$/, ""),
      method: opts.method || "GET",
      path: opts.path.startsWith("/") ? opts.path : `/${opts.path}`,
      body: opts.body == null ? null : JSON.stringify(opts.body),
      timeoutMs: opts.timeoutMs ?? 60_000,
      headers: {
        Accept: opts.stream ? "text/event-stream" : "application/json",
        ...(opts.body != null ? { "Content-Type": "application/json" } : {}),
        ...opts.headers,
      },
    });
    return {
      status: res.status,
      ok: res.status >= 200 && res.status < 300,
      headers: res.headers || {},
      text: res.body,
      json<T>() {
        return JSON.parse(res.body) as T;
      },
    };
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    if (/not allowed|unknown command|command.*not found/i.test(msg)) {
      return null;
    }
    throw toLlmError(err);
  }
}

export async function llmHttp(opts: HttpRequestOpts): Promise<HttpResponse> {
  if (opts.signal?.aborted) {
    throw new LlmError("cancelled", "Request cancelled", { retryable: false });
  }

  // Streaming needs a real ReadableStream — use fetch (proxy path in Vite).
  if (opts.stream) {
    return llmHttpFetch(opts);
  }

  const proxied = await viaTauriProxy(opts);
  if (proxied) return proxied;
  return llmHttpFetch(opts);
}

/** Streaming fetch (SSE). */
export async function llmHttpFetch(opts: HttpRequestOpts): Promise<HttpResponse & { bodyStream?: ReadableStream<Uint8Array> | null }> {
  const url = joinUrl(opts.baseUrl, opts.path);
  const ctrl = new AbortController();
  const onAbort = () => ctrl.abort();
  opts.signal?.addEventListener("abort", onAbort, { once: true });

  const timer =
    opts.timeoutMs && opts.timeoutMs > 0
      ? window.setTimeout(() => ctrl.abort(), opts.timeoutMs)
      : null;

  try {
    const res = await fetch(url, {
      method: opts.method || "GET",
      headers: {
        Accept: opts.stream ? "text/event-stream" : "application/json",
        ...(opts.body != null ? { "Content-Type": "application/json" } : {}),
        ...opts.headers,
      },
      body: opts.body == null ? undefined : JSON.stringify(opts.body),
      signal: ctrl.signal,
    });

    if (opts.stream) {
      return {
        status: res.status,
        ok: res.ok,
        headers: Object.fromEntries(res.headers.entries()),
        text: "",
        bodyStream: res.body,
        json<T = unknown>(): T {
          throw new LlmError("parse_error", "Cannot json() a stream response");
        },
      };
    }

    const text = await res.text();
    return {
      status: res.status,
      ok: res.ok,
      headers: Object.fromEntries(res.headers.entries()),
      text,
      json<T>() {
        return JSON.parse(text) as T;
      },
    };
  } catch (err) {
    throw toLlmError(err);
  } finally {
    if (timer != null) window.clearTimeout(timer);
    opts.signal?.removeEventListener("abort", onAbort);
  }
}

export function assertOk(res: HttpResponse, label: string): void {
  if (res.ok) return;
  const snippet = (res.text || "").slice(0, 240);
  if (res.status === 404 && /model/i.test(snippet)) {
    throw new LlmError("model_missing", snippet || `${label}: model not found`, {
      status: res.status,
      retryable: false,
    });
  }
  throw new LlmError(
    "http_error",
    `${label} failed (${res.status})${snippet ? `: ${snippet}` : ""}`,
    { status: res.status, retryable: res.status >= 500 },
  );
}
