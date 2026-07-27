/** Structured console logging for LLM orchestration. */

export type LlmLogLevel = "debug" | "info" | "warn" | "error";

export interface LlmLogEvent {
  level: LlmLogLevel;
  event: string;
  model?: string;
  durationMs?: number;
  promptChars?: number;
  completionChars?: number;
  error?: string;
  [key: string]: unknown;
}

type Listener = (e: LlmLogEvent) => void;

const listeners = new Set<Listener>();

export function onLlmLog(fn: Listener): () => void {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

export function llmLog(event: LlmLogEvent): void {
  for (const fn of listeners) {
    try {
      fn(event);
    } catch {
      /* ignore */
    }
  }
  const { level, event: name, ...rest } = event;
  const line = `[llm] ${name}`;
  if (level === "error") console.error(line, rest);
  else if (level === "warn") console.warn(line, rest);
  else if (level === "debug") console.debug(line, rest);
  else console.info(line, rest);
}
