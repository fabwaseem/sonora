/** OpenAI-compatible chat types used across providers. */

export type ChatRole = "system" | "user" | "assistant" | "tool";

export interface ChatMessage {
  role: ChatRole;
  content: string;
  name?: string;
}

export interface ChatRequest {
  model?: string;
  messages: ChatMessage[];
  temperature?: number;
  top_p?: number;
  max_tokens?: number;
  stream?: boolean;
  /** llama.cpp / OpenAI JSON mode */
  response_format?: { type: "text" | "json_object" };
  stop?: string[];
  /** Provider-specific passthrough (kept opaque). */
  extra?: Record<string, unknown>;
}

export interface ChatChoice {
  index: number;
  message: ChatMessage;
  finish_reason?: string | null;
}

export interface ChatUsage {
  prompt_tokens?: number;
  completion_tokens?: number;
  total_tokens?: number;
}

export interface ChatResponse {
  id?: string;
  model: string;
  choices: ChatChoice[];
  usage?: ChatUsage;
  /** Wall-clock ms for the full completion. */
  latencyMs: number;
  /** ms until first streamed token (0 if non-streaming). */
  firstTokenMs?: number;
}

export interface ChatStreamDelta {
  content: string;
  model?: string;
  done: boolean;
  finish_reason?: string | null;
}

export interface EmbeddingRequest {
  model?: string;
  input: string | string[];
}

export interface EmbeddingResponse {
  model: string;
  embeddings: number[][];
  latencyMs: number;
}

export interface LlmModelInfo {
  id: string;
  object?: string;
  owned_by?: string;
  /** Raw `/v1/models` payload for UI metadata. */
  raw?: Record<string, unknown>;
}
