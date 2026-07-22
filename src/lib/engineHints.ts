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

const XTTS: EngineCfgHints = {
  ...VIBEVOICE,
  name: "xtts",
  noop: true,
  hint: "XTTS Urdu-FT: set Speech language to Urdu (or Auto with Urdu text). Clone a native Urdu reference for best quality — English builtins are a weak match.",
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
  xtts: XTTS,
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

/** Engines that are the broad multilingual / all-language path. */
export function isOpenWorldLangEngine(
  engineName: string | null | undefined,
): boolean {
  return engineName === "omnivoice";
}

/**
 * Canonical Models-modal speech-language list (one English, includes Urdu, etc.).
 * Sorted by label. Do not build this from a raw engine union — that duplicates
 * English via en / en-us / en-gb / legacy "English" codes.
 */
export const SPEECH_FOCUS_LANGUAGES: { code: string; label: string }[] = [
  { code: "af", label: "Afrikaans" },
  { code: "sq", label: "Albanian" },
  { code: "am", label: "Amharic" },
  { code: "ar", label: "Arabic" },
  { code: "hy", label: "Armenian" },
  { code: "az", label: "Azerbaijani" },
  { code: "eu", label: "Basque" },
  { code: "be", label: "Belarusian" },
  { code: "bn", label: "Bengali" },
  { code: "bs", label: "Bosnian" },
  { code: "bg", label: "Bulgarian" },
  { code: "my", label: "Burmese" },
  { code: "ca", label: "Catalan" },
  { code: "zh", label: "Chinese" },
  { code: "hr", label: "Croatian" },
  { code: "cs", label: "Czech" },
  { code: "da", label: "Danish" },
  { code: "nl", label: "Dutch" },
  { code: "en", label: "English" },
  { code: "et", label: "Estonian" },
  { code: "fi", label: "Finnish" },
  { code: "fr", label: "French" },
  { code: "gl", label: "Galician" },
  { code: "ka", label: "Georgian" },
  { code: "de", label: "German" },
  { code: "el", label: "Greek" },
  { code: "gu", label: "Gujarati" },
  { code: "ha", label: "Hausa" },
  { code: "he", label: "Hebrew" },
  { code: "hi", label: "Hindi" },
  { code: "hu", label: "Hungarian" },
  { code: "is", label: "Icelandic" },
  { code: "id", label: "Indonesian" },
  { code: "ga", label: "Irish" },
  { code: "it", label: "Italian" },
  { code: "ja", label: "Japanese" },
  { code: "jv", label: "Javanese" },
  { code: "kn", label: "Kannada" },
  { code: "kk", label: "Kazakh" },
  { code: "km", label: "Khmer" },
  { code: "ko", label: "Korean" },
  { code: "ku", label: "Kurdish" },
  { code: "ky", label: "Kyrgyz" },
  { code: "lo", label: "Lao" },
  { code: "lv", label: "Latvian" },
  { code: "lt", label: "Lithuanian" },
  { code: "mk", label: "Macedonian" },
  { code: "ms", label: "Malay" },
  { code: "ml", label: "Malayalam" },
  { code: "mr", label: "Marathi" },
  { code: "mn", label: "Mongolian" },
  { code: "ne", label: "Nepali" },
  { code: "no", label: "Norwegian" },
  { code: "ps", label: "Pashto" },
  { code: "fa", label: "Persian" },
  { code: "pl", label: "Polish" },
  { code: "pt", label: "Portuguese" },
  { code: "pa", label: "Punjabi" },
  { code: "ro", label: "Romanian" },
  { code: "ru", label: "Russian" },
  { code: "sr", label: "Serbian" },
  { code: "si", label: "Sinhala" },
  { code: "sk", label: "Slovak" },
  { code: "sl", label: "Slovenian" },
  { code: "so", label: "Somali" },
  { code: "es", label: "Spanish" },
  { code: "sw", label: "Swahili" },
  { code: "sv", label: "Swedish" },
  { code: "tl", label: "Tagalog" },
  { code: "ta", label: "Tamil" },
  { code: "te", label: "Telugu" },
  { code: "th", label: "Thai" },
  { code: "tr", label: "Turkish" },
  { code: "uk", label: "Ukrainian" },
  { code: "ur", label: "Urdu" },
  { code: "uz", label: "Uzbek" },
  { code: "vi", label: "Vietnamese" },
  { code: "cy", label: "Welsh" },
  { code: "yo", label: "Yoruba" },
  { code: "zu", label: "Zulu" },
].sort((a, b) => a.label.localeCompare(b.label));

/** Human label for language coverage on model cards. */
export function engineLanguageCoverageLabel(engine: {
  name: string;
  languages?: { code: string }[];
}): string | null {
  const n = engine.languages?.length ?? 0;
  if (engine.name === "omnivoice") return "600+ languages";
  if (n <= 0) return null;
  return `${n} language${n === 1 ? "" : "s"}`;
}

/**
 * Prefer engines that list `languageCode` (ISO). OmniVoice always ranks first
 * for open-world coverage; Kokoro only for its voice groups.
 */
export function recommendEnginesForLanguage(
  languageCode: string | null | undefined,
  engines: { name: string; languages?: { code: string }[] }[],
): string[] {
  const raw = (languageCode || "").trim().toLowerCase();
  if (!raw || raw === "auto") {
    return ["omnivoice", "xtts", "voxcpm", "chatterbox", "qwen", "kokoro", "vibevoice"];
  }
  const primary =
    raw === "en-us" || raw === "en-gb"
      ? "en"
      : raw.split("-")[0]?.split("_")[0] || raw;
  const priority = [
    "omnivoice",
    "xtts",
    "voxcpm",
    "chatterbox",
    "qwen",
    "kokoro",
    "vibevoice",
  ];
  const byName = new Map(engines.map((e) => [e.name, e]));
  const ranked: string[] = [];
  for (const name of priority) {
    const eng = byName.get(name);
    if (!eng) continue;
    if (name === "omnivoice" || name === "vibevoice") {
      ranked.push(name);
      continue;
    }
    const codes = new Set(
      (eng.languages ?? []).map((l) => {
        const c = l.code.toLowerCase();
        if (c === "en-us" || c === "en-gb") return "en";
        return c.split("-")[0] || c;
      }),
    );
    if (name === "kokoro") {
      if (codes.has(primary) || codes.has(raw)) ranked.push(name);
      continue;
    }
    if (codes.has(raw) || codes.has(primary)) ranked.push(name);
  }
  return ranked;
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
  xtts: 1.0,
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
