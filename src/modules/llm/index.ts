/**
 * Sonora LLM orchestration layer.
 *
 * Runtime: llama.cpp server (OpenAI-compatible HTTP / Router Mode).
 * Sonora owns prompts, cleanup, settings, health UX — not GGUF loading.
 */

export type { LLMProvider } from "./types/provider";
export type {
  ChatMessage,
  ChatRequest,
  ChatResponse,
  ChatStreamDelta,
  EmbeddingRequest,
  EmbeddingResponse,
  LlmModelInfo,
} from "./types/chat";
export type {
  BenchmarkResult,
  BenchmarkSample,
  LlmHealthSnapshot,
  LlmMetrics,
} from "./types/health";
export type { LlmUserSettings } from "./types/settings";
export { DEFAULT_LLM_SETTINGS } from "./types/settings";
export { LlmError } from "./types/errors";

export { LlamaCppProvider } from "./providers/llama.provider";
export { PromptService } from "./services/prompt.service";
export { CleanupService } from "./services/cleanup.service";
export { passesGuards } from "./utils/guards";
export type { CleanupInput, CleanupOutput } from "./services/cleanup.service";
export { HealthService } from "./services/health.service";
export { BenchmarkService } from "./services/benchmark.service";
export {
  LlmService,
  getLlmService,
  resetLlmServiceForTests,
} from "./services/llm.service";
export {
  readLlmSettings,
  writeLlmSettings,
  patchLlmSettings,
} from "./config/settings.store";
export { onLlmLog } from "./utils/logger";
export { PROMPT_TEMPLATES } from "./prompts/templates";
