/**
 * Facade / DI root for Sonora's LLM orchestration layer.
 * All app code should use this — never talk to llama.cpp outside providers.
 */

import {
  patchLlmSettings,
  readLlmSettings,
  writeLlmSettings,
} from "../config/settings.store";
import { LlamaCppProvider } from "../providers/llama.provider";
import type { ChatRequest, ChatResponse, LlmModelInfo } from "../types/chat";
import type { BenchmarkResult, LlmHealthSnapshot } from "../types/health";
import type { LLMProvider } from "../types/provider";
import type { LlmUserSettings } from "../types/settings";
import { BenchmarkService } from "./benchmark.service";
import {
  CleanupService,
  type CleanupInput,
  type CleanupOutput,
} from "./cleanup.service";
import { HealthService } from "./health.service";
import { PromptService } from "./prompt.service";

export type ProviderId = "llamacpp";

export class LlmService {
  private provider: LlamaCppProvider;
  private prompts = new PromptService();
  readonly cleanup: CleanupService;
  readonly health: HealthService;
  readonly benchmark: BenchmarkService;
  private settings: LlmUserSettings;

  constructor(settings?: LlmUserSettings) {
    this.settings = settings ?? readLlmSettings();
    this.provider = new LlamaCppProvider(this.settings);
    this.cleanup = new CleanupService(
      this.provider,
      this.prompts,
      () => this.settings,
    );
    this.health = new HealthService(this.provider);
    this.benchmark = new BenchmarkService(this.provider, () => this.settings);
  }

  getSettings(): LlmUserSettings {
    return this.settings;
  }

  updateSettings(patch: Partial<LlmUserSettings>): LlmUserSettings {
    this.settings = patchLlmSettings(patch);
    this.provider.updateSettings(this.settings);
    writeLlmSettings(this.settings);
    return this.settings;
  }

  getProvider(): LLMProvider {
    return this.provider;
  }

  async initialize(): Promise<LlmHealthSnapshot> {
    try {
      await this.provider.initialize();
    } catch {
      /* health snapshot carries offline state */
    }
    return this.health.refresh();
  }

  async listModels(signal?: AbortSignal): Promise<LlmModelInfo[]> {
    return this.provider.listModels(signal);
  }

  /**
   * Switch active model for subsequent requests.
   * llama.cpp Router autoloads on the next chat — no process restart.
   */
  async selectModel(modelId: string, opts?: { warmup?: boolean }): Promise<void> {
    this.updateSettings({ preferredModel: modelId });
    if (opts?.warmup !== false) {
      try {
        await this.provider.loadModel(modelId);
      } catch {
        /* selection still persists; warmup may fail if server busy */
      }
    }
  }

  chat(req: ChatRequest, signal?: AbortSignal): Promise<ChatResponse> {
    return this.provider.chat(req, signal);
  }

  stream(req: ChatRequest, signal?: AbortSignal) {
    return this.provider.stream(req, signal);
  }

  cleanupTranscript(
    input: CleanupInput,
    opts?: { signal?: AbortSignal; model?: string },
  ): Promise<CleanupOutput> {
    return this.cleanup.cleanup(input, opts);
  }

  runBenchmark(opts?: {
    runs?: number;
    model?: string;
    signal?: AbortSignal;
  }): Promise<BenchmarkResult> {
    return this.benchmark.run(opts);
  }
}

/** Process-wide singleton for the desktop app. */
let singleton: LlmService | null = null;

export function getLlmService(): LlmService {
  if (!singleton) singleton = new LlmService();
  return singleton;
}

export function resetLlmServiceForTests(): void {
  singleton?.health.stop();
  singleton = null;
}
