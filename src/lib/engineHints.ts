/**
 * Per-engine UI hints for the CFG / guidance slider.
 * Mirrors the web app's engineHints — keep in sync when adding engines.
 */

export interface EngineCfgHints {
  name: string;
  min: number;
  max: number;
  step: number;
  default: number;
  precision: number;
  label: string;
  /** When true, slider is shown but the engine ignores the value. */
  noop?: boolean;
  hint?: string;
}

const VIBEVOICE: EngineCfgHints = {
  name: "vibevoice",
  min: 0.5,
  max: 5.0,
  step: 0.1,
  default: 1.3,
  precision: 1,
  label: "Guidance (CFG)",
  hint: "Higher = stricter voice clone; lower = more natural.",
};

const KOKORO: EngineCfgHints = {
  ...VIBEVOICE,
  name: "kokoro",
  noop: true,
  hint: "Kokoro ignores CFG — switch engines to use this control.",
};

const CHATTERBOX: EngineCfgHints = {
  name: "chatterbox",
  min: 0.0,
  max: 1.0,
  step: 0.05,
  default: 0.5,
  precision: 2,
  label: "CFG weight",
  hint: "Lower = natural pacing; higher = stricter clone. Pairs with Exaggeration.",
};

const OMNIVOICE: EngineCfgHints = {
  ...VIBEVOICE,
  name: "omnivoice",
  noop: true,
  hint: "OmniVoice ignores CFG — fidelity comes from the reference clip.",
};

const VOXCPM: EngineCfgHints = {
  name: "voxcpm",
  min: 1.0,
  max: 3.0,
  step: 0.1,
  default: 2.0,
  precision: 1,
  label: "Guidance (CFG)",
  hint: "Higher = stricter reference / style; lower = more natural.",
};

const QWEN: EngineCfgHints = {
  ...VIBEVOICE,
  name: "qwen",
  noop: true,
  hint: "Qwen ignores CFG — use Advanced generation below.",
};

const BY_ENGINE: Record<string, EngineCfgHints> = {
  vibevoice: VIBEVOICE,
  kokoro: KOKORO,
  chatterbox: CHATTERBOX,
  omnivoice: OMNIVOICE,
  voxcpm: VOXCPM,
  qwen: QWEN,
};

export function getCfgHints(engineName: string | null | undefined): EngineCfgHints {
  if (engineName && BY_ENGINE[engineName]) return BY_ENGINE[engineName];
  return VIBEVOICE;
}

export function getDefaultCfgForEngine(
  engineName: string | null | undefined,
): number {
  return getCfgHints(engineName).default;
}

/** Kokoro filters the voice list by language; others with languages use it as a synth param. */
export function isFilterLangEngine(engineName: string | null | undefined): boolean {
  return engineName === "kokoro";
}

export function isSynthLangEngine(
  engineName: string | null | undefined,
  languageCount: number,
): boolean {
  return languageCount > 0 && !isFilterLangEngine(engineName);
}

export const QUALITY_TIMESTEPS = {
  fast: 5,
  balanced: 10,
  high: 25,
} as const;

export type VoxQuality = keyof typeof QUALITY_TIMESTEPS;

export const QWEN_DEFAULTS = {
  temperature: 0.9,
  topP: 0.9,
  topK: 50,
  repetitionPenalty: 1.1,
} as const;

/**
 * Rough wall-clock seconds of synthesis per second of speech (GPU, model warm).
 * Tuned for UI ETA — not a benchmark.
 */
const GEN_RTF: Record<string, number> = {
  kokoro: 0.08,
  chatterbox: 0.65,
  vibevoice: 1.4,
  omnivoice: 0.9,
  voxcpm: 1.1,
  qwen: 0.95,
};

export interface GenEstimateOpts {
  engineName: string | null | undefined;
  text: string;
  device?: string | null;
  /** Kokoro speaking rate (higher → shorter audio → less gen time). */
  kokoroSpeed?: number;
  /** VoxCPM quality preset — scales with diffusion steps. */
  voxQuality?: VoxQuality;
}

/** Estimated seconds until synthesis finishes (not output audio length). */
export function estimateGenerationSec(opts: GenEstimateOpts): number {
  const words = opts.text.trim() ? opts.text.trim().split(/\s+/).length : 0;
  if (words === 0) return 0;

  const speed =
    opts.engineName === "kokoro"
      ? Math.max(opts.kokoroSpeed ?? 1, 0.25)
      : 1;
  const audioSec = (words / 150) * 60 / speed;

  let rtf = GEN_RTF[opts.engineName ?? ""] ?? 1.2;
  if (opts.engineName === "voxcpm") {
    const steps = QUALITY_TIMESTEPS[opts.voxQuality ?? "balanced"];
    rtf *= steps / QUALITY_TIMESTEPS.balanced;
  }

  const onCpu = (opts.device ?? "").toLowerCase().includes("cpu");
  if (onCpu) rtf *= 5.5;

  // Fixed per-call overhead (IPC / encode / cache write).
  const overhead = onCpu ? 1.2 : 0.35;
  return Math.max(0.4, audioSec * rtf + overhead);
}
