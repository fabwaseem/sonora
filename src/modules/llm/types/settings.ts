/** User preferences only — never runtime GGUF / GPU config. */

export interface LlmUserSettings {
  /** llama-server base URL, e.g. http://127.0.0.1:8080 */
  serverUrl: string;
  /** Model id as advertised by GET /v1/models (router mode). */
  preferredModel: string;
  temperature: number;
  topP: number;
  maxTokens: number;
  /** Soft preference shown in UI; router owns real context. */
  contextLength: number;
  streamingEnabled: boolean;
  systemPrompt: string;
  /** Appended to the cleanup system prompt when non-empty. */
  customCleanupPrompt: string;
  requestTimeoutMs: number;
  maxRetries: number;
}

export const DEFAULT_LLM_SETTINGS: LlmUserSettings = {
  serverUrl: "http://127.0.0.1:8080",
  preferredModel: "",
  temperature: 0.2,
  topP: 0.9,
  maxTokens: 1024,
  contextLength: 8192,
  streamingEnabled: true,
  systemPrompt: "",
  customCleanupPrompt: "",
  requestTimeoutMs: 60_000,
  maxRetries: 2,
};
