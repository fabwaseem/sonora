/** Preferences for global voice typing (dictation). */

/** toggle = push to record (2nd press types); ptt = hold to record (release types). */
export type DictationMode = "toggle" | "ptt";
export type InjectMethod = "auto" | "uia" | "unicode" | "clipboard";

export interface AppLanguageProfile {
  /** Process exe name, e.g. "Code.exe" (case-insensitive) */
  exe: string;
  language: string;
}

export interface DictationPrefs {
  enabled: boolean;
  /** Tauri global-shortcut string, e.g. CommandOrControl+Shift+Space */
  hotkey: string;
  mode: DictationMode;
  /** ASR engine catalog key, or "" to use active studio model */
  model: string;
  /**
   * Forced ASR language code, or "" for robust auto-detect.
   * When empty, detection locks for the session after the first confident take.
   */
  language: string;
  /**
   * After auto-detect, keep using that language for later takes (avoids
   * English/Urdu flip-flopping mid-session).
   */
  lockDetectedLanguage: boolean;
  /**
   * Optional allowlist for auto-detect (e.g. ["en","ur","hi"]).
   * Empty = all Whisper languages. Sister-language confusion respects this.
   */
  autoLanguageHints: string[];
  injectMethod: InjectMethod;
  /** Require an editable-looking focus target before listening */
  requireTextFocus: boolean;
  soundFeedback: boolean;
  autoPunctuation: boolean;
  autoCapitalize: boolean;
  /** Strip um/uh/erm filler words */
  removeFillers: boolean;
  /** Voice commands: new line, undo, select previous paragraph, punctuation, … */
  spokenCommands: boolean;
  /**
   * Seconds of silence before sealing an utterance.
   * Premium default ~0.25s (Silero-style speech_end); 0 = use 0.25.
   */
  silenceTimeoutSec: number;
  /** Max seconds per session */
  maxSeconds: number;
  /** How often to re-transcribe while speaking (ms). Target ~250–750. */
  chunkMs: number;
  /** Rolling PCM window sent on mid-ticks (seconds). */
  ringBufferSec: number;
  closeToTray: boolean;
  /** Launch Sonora when Windows signs in */
  startWithWindows: boolean;
  /** Always-on-top floating mic button */
  floatingMic: boolean;
  /** Gate Whisper with energy VAD (skip silent chunks) */
  vadEnabled: boolean;
  /** Server-side Silero VAD trim/gate on dictate clips */
  sileroVad: boolean;
  /** Optional DeepFilterNet denoise before ASR (needs deepfilternet installed) */
  deepFilterDenoise: boolean;
  /** Stream token partials to the overlay while dictating */
  streamingPartials: boolean;
  /**
   * Prefer browser AGC/NS. OpenWhispr disables these for lower latency;
   * leave on for noisy mics, off for cleaner raw capture.
   */
  browserAudioProcessing: boolean;
  /** Optional LLM cleanup via llama.cpp (final utterance only). */
  llmCleanup: boolean;
  /** Force LLM cleanup when mean token confidence is below threshold. */
  cleanupOnLowConfidence: boolean;
  confidenceThreshold: number;
  /**
   * @deprecated Migrated into `vs.llm.settings` (llama.cpp). Kept for one-time read.
   */
  ollamaUrl?: string;
  /** @deprecated Migrated into `vs.llm.settings`. */
  ollamaModel?: string;
  /** Inject window-title terms into ASR prompt + cleanup dictionary. */
  contextInjection: boolean;
  /** Learn dictionary corrections from post-inject field edits (Windows UIA). */
  autoLearn: boolean;
  /** Per-process language overrides */
  appLanguageProfiles: AppLanguageProfile[];
}

const KEY = "vs.dictation.prefs";
/** Bump when shipping new premium defaults so older installs adopt them once. */
const PREFS_VERSION = 4;
const VERSION_KEY = "vs.dictation.prefs.version";

export const DEFAULT_DICTATION_PREFS: DictationPrefs = {
  enabled: true,
  hotkey: "CommandOrControl+Shift+Space",
  mode: "toggle",
  model: "",
  language: "",
  lockDetectedLanguage: true,
  autoLanguageHints: ["en", "ur", "hi"],
  injectMethod: "auto",
  requireTextFocus: true,
  soundFeedback: true,
  autoPunctuation: true,
  autoCapitalize: true,
  removeFillers: true,
  spokenCommands: true,
  // Silero-style speech_end ≈ 250ms — don't wait a full second.
  silenceTimeoutSec: 0.25,
  maxSeconds: 60,
  chunkMs: 750,
  ringBufferSec: 5,
  closeToTray: true,
  startWithWindows: false,
  floatingMic: false,
  // Quality pipeline — always on; not exposed in Settings.
  vadEnabled: true,
  sileroVad: true,
  deepFilterDenoise: false,
  streamingPartials: true,
  browserAudioProcessing: true,
  llmCleanup: true,
  cleanupOnLowConfidence: true,
  confidenceThreshold: 0.72,
  contextInjection: true,
  autoLearn: true,
  appLanguageProfiles: [],
};

export function readDictationPrefs(): DictationPrefs {
  try {
    const raw = localStorage.getItem(KEY);
    if (!raw) {
      try {
        localStorage.setItem(VERSION_KEY, String(PREFS_VERSION));
      } catch {
        /* ignore */
      }
      return { ...DEFAULT_DICTATION_PREFS };
    }
    const parsed = JSON.parse(raw) as Partial<DictationPrefs>;
    const profiles = Array.isArray(parsed.appLanguageProfiles)
      ? parsed.appLanguageProfiles
          .filter((p) => p && typeof p.exe === "string" && typeof p.language === "string")
          .map((p) => ({
            exe: String(p.exe).trim(),
            language: String(p.language).trim(),
          }))
          .filter((p) => p.exe)
          .slice(0, 50)
      : [];
    const hints = Array.isArray(parsed.autoLanguageHints)
      ? parsed.autoLanguageHints
          .map((h) => String(h || "").trim().toLowerCase())
          .filter(Boolean)
          .slice(0, 24)
      : DEFAULT_DICTATION_PREFS.autoLanguageHints;

    const prefs: DictationPrefs = {
      ...DEFAULT_DICTATION_PREFS,
      ...parsed,
      silenceTimeoutSec:
        typeof parsed.silenceTimeoutSec === "number"
          ? parsed.silenceTimeoutSec
          : DEFAULT_DICTATION_PREFS.silenceTimeoutSec,
      chunkMs:
        typeof parsed.chunkMs === "number"
          ? parsed.chunkMs
          : DEFAULT_DICTATION_PREFS.chunkMs,
      ringBufferSec:
        typeof parsed.ringBufferSec === "number"
          ? parsed.ringBufferSec
          : DEFAULT_DICTATION_PREFS.ringBufferSec,
      lockDetectedLanguage:
        typeof parsed.lockDetectedLanguage === "boolean"
          ? parsed.lockDetectedLanguage
          : DEFAULT_DICTATION_PREFS.lockDetectedLanguage,
      autoLanguageHints: hints,
      appLanguageProfiles: profiles,
    };

    // One-shot adopt premium defaults when prefs version advances.
    const ver = Number(localStorage.getItem(VERSION_KEY) || "0");
    if (ver < PREFS_VERSION) {
      if (prefs.silenceTimeoutSec >= 0.7) prefs.silenceTimeoutSec = 0.25;
      if (prefs.chunkMs >= 1500) prefs.chunkMs = 750;
      if (!parsed.ringBufferSec) prefs.ringBufferSec = 5;
      if (ver < 3) {
        if (typeof parsed.lockDetectedLanguage !== "boolean") {
          prefs.lockDetectedLanguage = true;
        }
        if (!Array.isArray(parsed.autoLanguageHints)) {
          prefs.autoLanguageHints = [...DEFAULT_DICTATION_PREFS.autoLanguageHints];
        }
      }
      if (ver < 4) {
        // Simplified Settings: bake quality pipeline on permanently.
        prefs.requireTextFocus = true;
        prefs.removeFillers = true;
        prefs.spokenCommands = true;
        prefs.autoPunctuation = true;
        prefs.autoCapitalize = true;
        prefs.vadEnabled = true;
        prefs.sileroVad = true;
        prefs.streamingPartials = true;
        prefs.browserAudioProcessing = true;
        prefs.contextInjection = true;
        prefs.autoLearn = true;
        prefs.lockDetectedLanguage = true;
        prefs.injectMethod = "auto";
        prefs.llmCleanup = true;
        prefs.cleanupOnLowConfidence = true;
        prefs.confidenceThreshold = 0.72;
        prefs.silenceTimeoutSec = 0.25;
        prefs.chunkMs = 750;
        prefs.ringBufferSec = 5;
        if (!prefs.autoLanguageHints?.length) {
          prefs.autoLanguageHints = [...DEFAULT_DICTATION_PREFS.autoLanguageHints];
        }
      }
      try {
        localStorage.setItem(VERSION_KEY, String(PREFS_VERSION));
        localStorage.setItem(KEY, JSON.stringify(prefs));
      } catch {
        /* ignore */
      }
    }

    // Hidden quality knobs stay on even if older storage still has them off.
    prefs.requireTextFocus = true;
    prefs.removeFillers = true;
    prefs.spokenCommands = true;
    prefs.autoPunctuation = true;
    prefs.autoCapitalize = true;
    prefs.vadEnabled = true;
    prefs.sileroVad = true;
    prefs.streamingPartials = true;
    prefs.browserAudioProcessing = true;
    prefs.contextInjection = true;
    prefs.autoLearn = true;
    prefs.lockDetectedLanguage = true;
    prefs.injectMethod = "auto";
    prefs.llmCleanup = true;
    prefs.cleanupOnLowConfidence = true;
    prefs.confidenceThreshold = 0.72;
    prefs.silenceTimeoutSec = 0.25;
    prefs.chunkMs = 750;
    prefs.ringBufferSec = 5;
    if (!prefs.autoLanguageHints?.length) {
      prefs.autoLanguageHints = [...DEFAULT_DICTATION_PREFS.autoLanguageHints];
    }

    return prefs;
  } catch {
    return { ...DEFAULT_DICTATION_PREFS };
  }
}

export function writeDictationPrefs(prefs: DictationPrefs): void {
  const next: DictationPrefs = {
    ...prefs,
    // Quality pipeline is not user-configurable anymore.
    requireTextFocus: true,
    removeFillers: true,
    spokenCommands: true,
    autoPunctuation: true,
    autoCapitalize: true,
    vadEnabled: true,
    sileroVad: true,
    streamingPartials: true,
    browserAudioProcessing: true,
    contextInjection: true,
    autoLearn: true,
    lockDetectedLanguage: true,
    injectMethod: "auto",
    llmCleanup: true,
    cleanupOnLowConfidence: true,
    confidenceThreshold: 0.72,
    silenceTimeoutSec: 0.25,
    chunkMs: 750,
    ringBufferSec: 5,
    autoLanguageHints: prefs.autoLanguageHints?.length
      ? prefs.autoLanguageHints
      : [...DEFAULT_DICTATION_PREFS.autoLanguageHints],
  };
  try {
    localStorage.setItem(KEY, JSON.stringify(next));
  } catch {
    /* ignore */
  }
}

/** Resolve language for the focused process, falling back to global pref. */
export function languageForApp(
  exe: string,
  prefs: DictationPrefs,
): string {
  const needle = exe.trim().toLowerCase();
  if (!needle) return prefs.language || "";
  const base = needle.replace(/\.exe$/i, "");
  const hit = prefs.appLanguageProfiles.find((p) => {
    const pe = p.exe.trim().toLowerCase();
    if (!pe) return false;
    const peBase = pe.replace(/\.exe$/i, "");
    return pe === needle || peBase === base || pe === base || peBase === needle;
  });
  return (hit?.language || prefs.language || "").trim();
}

/** Spoken punctuation → symbols (applied before inject). */
export function applySpokenPunctuation(text: string): string {
  let t = text;
  const rules: [RegExp, string][] = [
    [/\bnew paragraph\b/gi, "\n\n"],
    [/\bnew line\b/gi, "\n"],
    [/\bfull stop\b/gi, "."],
    [/\bperiod\b/gi, "."],
    [/\bcomma\b/gi, ","],
    [/\bquestion mark\b/gi, "?"],
    [/\bexclamation mark\b/gi, "!"],
    [/\bsemicolon\b/gi, ";"],
    [/\bcolon\b/gi, ":"],
    [/\bdash\b/gi, "—"],
    [/\bellipsis\b/gi, "…"],
    [/\bopen quote\b/gi, "“"],
    [/\bclose quote\b/gi, "”"],
  ];
  for (const [re, rep] of rules) t = t.replace(re, rep);
  return t.replace(/[ \t]+\n/g, "\n").replace(/\n[ \t]+/g, "\n");
}

export function applyAutoCapitalize(text: string): string {
  return text.replace(/(^|[.!?]\s+)([a-z])/g, (_, a: string, b: string) => a + b.toUpperCase());
}

function normalizePhrase(text: string): string {
  return text
    .normalize("NFKC")
    .trim()
    .toLowerCase()
    .replace(/['']/g, "'")
    .replace(/[^\p{L}\p{N}\s]+/gu, " ")
    .replace(/\s+/g, " ")
    .trim();
}

/** YouTube / subtitle junk — never inject as voice typing. */
const HARD_HALLUCINATIONS = new Set([
  "thanks for watching",
  "thank you for watching",
  "thanks for listening",
  "thank you for listening",
  "please subscribe",
  "like and subscribe",
  "subscribe",
  "subtitles by the amara org community",
  "subtitles by the amara.org community",
  "we'll be right back",
  "see you next time",
  "ご視聴ありがとうございました",
  "구독과 좋아요 부탁드려요",
  "谢谢观看",
  "感谢观看",
  "gracias por ver",
  "merci d avoir regarde",
  "danke fur das zuschauen",
  "شكرا للمشاهدة",
  "देखने के लिए धन्यवाद",
  "دیکھنے کے لیے شکریہ",
]);

/** Common silence fillers — drop when audio looks quiet. */
const SOFT_HALLUCINATIONS = new Set([
  "thank you",
  "thanks",
  "you",
  "bye",
  "goodbye",
  "okay",
  "ok",
  "oh",
  "uh",
  "um",
  "hmm",
  "ah",
  "so",
  "the",
  "ありがとう",
  "ありがとうございます",
  "감사합니다",
  "谢谢",
  "شكرا",
  "धन्यवाद",
  "شکریہ",
  "gracias",
  "merci",
  "danke",
]);

/**
 * Strip Whisper non-speech hallucinations before typing.
 * Soft phrases (esp. "thank you") are removed when speechRatio is low.
 */
export function scrubDictationText(
  text: string,
  speechRatio = 1,
): string {
  let t = (text || "").trim();
  if (!t) return "";
  const norm = normalizePhrase(t);
  if (!norm) return "";
  if (HARD_HALLUCINATIONS.has(norm)) return "";
  if (speechRatio < 0.28 && SOFT_HALLUCINATIONS.has(norm)) return "";
  // Trailing YouTube outros glued onto real speech.
  for (const phrase of HARD_HALLUCINATIONS) {
    if (phrase.length < 12) continue;
    if (norm.endsWith(phrase) || norm.endsWith(` ${phrase}`)) {
      const re = new RegExp(
        `[\\s.,;:!?…]*${phrase.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}[\\s.,;:!?…]*$`,
        "i",
      );
      t = t.replace(re, "").trim();
      break;
    }
  }
  return t;
}

/** True when a delta alone is a known hallucination (never type it). */
export function isHallucinationDelta(delta: string, speechRatio = 1): boolean {
  const norm = normalizePhrase(delta);
  if (!norm) return true;
  if (HARD_HALLUCINATIONS.has(norm)) return true;
  if (SOFT_HALLUCINATIONS.has(norm) && speechRatio < 0.35) return true;
  // Bare "thank you" injected mid-utterance is almost always Whisper on pause.
  if (norm === "thank you" || norm === "thanks") return true;
  return false;
}

/**
 * Diff previous full transcript vs next; return ONLY new words to type.
 * Never re-injects earlier words when Whisper rewrites capitalization/punctuation.
 */
export function transcriptDelta(prev: string, next: string): string {
  const a = prev.trimEnd();
  const b = next.trim();
  if (!b) return "";
  if (!a) return b;

  if (b.startsWith(a)) {
    return b.slice(a.length).replace(/^\s+/, (m) => (m.length ? " " : ""));
  }
  if (b.toLowerCase().startsWith(a.toLowerCase())) {
    // Same text with different casing on the shared prefix — only type the tail.
    return b.slice(a.length).replace(/^\s+/, (m) => (m.length ? " " : ""));
  }

  const norm = (w: string) =>
    w.replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu, "").toLowerCase();

  const aw = a.split(/\s+/).filter(Boolean);
  const bw = b.split(/\s+/).filter(Boolean);
  let i = 0;
  while (i < aw.length && i < bw.length && norm(aw[i]!) === norm(bw[i]!)) {
    i += 1;
  }

  // No overlap: Whisper rewrote the start (or user cleared). Do not dump the
  // whole transcript again — wait for a fresh utterance / buffer reset.
  if (i === 0) return "";

  const rest = bw.slice(i).join(" ");
  if (!rest) return "";
  return ` ${rest}`;
}
