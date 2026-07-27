/** Typed errors for the LLM orchestration layer. */

export type LlmErrorCode =
  | "server_unavailable"
  | "timeout"
  | "cancelled"
  | "invalid_response"
  | "model_missing"
  | "out_of_vram"
  | "http_error"
  | "parse_error"
  | "not_initialized"
  | "unsupported";

export class LlmError extends Error {
  readonly code: LlmErrorCode;
  readonly status?: number;
  readonly cause?: unknown;
  readonly retryable: boolean;

  constructor(
    code: LlmErrorCode,
    message: string,
    opts?: { status?: number; cause?: unknown; retryable?: boolean },
  ) {
    super(message);
    this.name = "LlmError";
    this.code = code;
    this.status = opts?.status;
    this.cause = opts?.cause;
    this.retryable =
      opts?.retryable ??
      (code === "server_unavailable" ||
        code === "timeout" ||
        code === "http_error");
  }
}

export function toLlmError(err: unknown, fallback = "LLM request failed"): LlmError {
  if (err instanceof LlmError) return err;
  if (err instanceof DOMException && err.name === "AbortError") {
    return new LlmError("cancelled", "Request cancelled", { retryable: false });
  }
  const msg = err instanceof Error ? err.message : String(err);
  if (/failed to fetch|networkerror|econnrefused/i.test(msg)) {
    return new LlmError("server_unavailable", "llama.cpp server unavailable", {
      cause: err,
      retryable: true,
    });
  }
  if (/timeout|timed out/i.test(msg)) {
    return new LlmError("timeout", msg, { cause: err, retryable: true });
  }
  if (/out of memory|oom|vram|cuda.*memory/i.test(msg)) {
    return new LlmError("out_of_vram", msg, { cause: err, retryable: false });
  }
  return new LlmError("http_error", msg || fallback, { cause: err });
}
