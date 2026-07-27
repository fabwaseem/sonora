import type {
  ChatRequest,
  ChatResponse,
  ChatStreamDelta,
  EmbeddingRequest,
  EmbeddingResponse,
  LlmModelInfo,
} from "./chat";
import type { LlmHealthSnapshot } from "./health";

/**
 * Provider-agnostic LLM surface.
 * Business logic (cleanup, prompts, UX) must depend only on this interface.
 */
export interface LLMProvider {
  readonly id: string;
  readonly displayName: string;

  initialize(): Promise<void>;
  health(): Promise<LlmHealthSnapshot>;

  chat(req: ChatRequest, signal?: AbortSignal): Promise<ChatResponse>;

  /** Yields incremental content deltas; final chunk has done=true. */
  stream(
    req: ChatRequest,
    signal?: AbortSignal,
  ): AsyncGenerator<ChatStreamDelta, void, unknown>;

  listModels(signal?: AbortSignal): Promise<LlmModelInfo[]>;

  /**
   * Soft “load”: send a tiny chat with the model id so llama.cpp Router
   * autoloads it. No GGUF path handling in Sonora.
   */
  loadModel(modelId: string, signal?: AbortSignal): Promise<void>;

  /**
   * Best-effort unload when the server exposes an endpoint; otherwise no-op.
   * llama.cpp Router may ignore this — callers must tolerate that.
   */
  unloadModel(modelId: string, signal?: AbortSignal): Promise<void>;

  embeddings?(
    req: EmbeddingRequest,
    signal?: AbortSignal,
  ): Promise<EmbeddingResponse>;

  cancelGeneration?(requestId?: string): Promise<void>;

  supportsStreaming(): boolean;
  supportsVision(): boolean;
  supportsJson(): boolean;
  supportsToolCalling(): boolean;
  supportsGrammar(): boolean;
  supportsEmbeddings(): boolean;
}
