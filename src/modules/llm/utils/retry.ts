import { LlmError, toLlmError } from "../types/errors";

export async function withRetries<T>(
  fn: (attempt: number) => Promise<T>,
  opts: {
    maxRetries: number;
    signal?: AbortSignal;
    label?: string;
  },
): Promise<T> {
  let last: unknown;
  const attempts = Math.max(0, opts.maxRetries) + 1;
  for (let i = 0; i < attempts; i++) {
    if (opts.signal?.aborted) {
      throw new LlmError("cancelled", "Request cancelled", { retryable: false });
    }
    try {
      return await fn(i);
    } catch (err) {
      last = err;
      const e = toLlmError(err);
      if (!e.retryable || i >= attempts - 1) throw e;
      const backoff = Math.min(2000, 150 * 2 ** i);
      await sleep(backoff, opts.signal);
    }
  }
  throw toLlmError(last, opts.label || "retry exhausted");
}

function sleep(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(new LlmError("cancelled", "Request cancelled", { retryable: false }));
      return;
    }
    const t = window.setTimeout(resolve, ms);
    const onAbort = () => {
      window.clearTimeout(t);
      reject(new LlmError("cancelled", "Request cancelled", { retryable: false }));
    };
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}
