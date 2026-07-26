/**
 * Session language lock + script-consistency cleanup for dictation.
 * Keeps auto-detect from flipping mid-use and strips mixed-script junk.
 */

export type ScriptFamily =
  | "latin"
  | "arabic"
  | "devanagari"
  | "cjk"
  | "cyrillic"
  | "other";

/** Primary writing system expected for a Whisper language code. */
const LANG_SCRIPT: Record<string, ScriptFamily> = {
  en: "latin",
  es: "latin",
  fr: "latin",
  de: "latin",
  it: "latin",
  pt: "latin",
  nl: "latin",
  pl: "latin",
  tr: "latin",
  id: "latin",
  ms: "latin",
  vi: "latin",
  sw: "latin",
  ha: "latin",
  yo: "latin",
  ur: "arabic",
  ar: "arabic",
  fa: "arabic",
  ps: "arabic",
  hi: "devanagari",
  mr: "devanagari",
  ne: "devanagari",
  sa: "devanagari",
  zh: "cjk",
  yue: "cjk",
  ja: "cjk",
  ko: "cjk",
  ru: "cyrillic",
  uk: "cyrillic",
  bg: "cyrillic",
  sr: "cyrillic",
};

const SCRIPT_RE: Record<ScriptFamily, RegExp> = {
  latin: /[A-Za-z\u00C0-\u024F\u1E00-\u1EFF]/,
  arabic: /[\u0600-\u06FF\u0750-\u077F\u08A0-\u08FF\uFB50-\uFDFF\uFE70-\uFEFF]/,
  devanagari: /[\u0900-\u097F]/,
  cjk: /[\u3040-\u30FF\u3400-\u4DBF\u4E00-\u9FFF\uAC00-\uD7AF\uF900-\uFAFF]/,
  cyrillic: /[\u0400-\u04FF]/,
  other: /[\p{L}]/u,
};

/** Shared punctuation / digits kept in every language. */
const KEEP_RE =
  /[\s\d_.,!?;:…—–\-'"“”‘’()[\]{}@#%&*+=/\\<>$€£¥°•·]/;

/** Whisper often confuses these on short clips. */
const CONFUSION_PREFER: Record<string, string[]> = {
  ar: ["ur", "fa"],
  fa: ["ur", "ar"],
  ur: ["ar", "fa"],
  hi: ["en"],
  en: ["hi"],
};

export interface LanguageObservation {
  code: string;
  confidence: number | null;
}

export interface LanguageLockState {
  /** Forced from prefs / app profile (never overwritten by detect). */
  forced: string | null;
  /** Sticky auto-detect lock for this app session. */
  sticky: string | null;
  stickyConfidence: number;
  /** Recent detect votes (code → score sum). */
  votes: Record<string, number>;
}

export function createLanguageLockState(
  forced: string | null = null,
): LanguageLockState {
  const f = (forced || "").trim().toLowerCase();
  return {
    forced: f && f !== "auto" ? f : null,
    sticky: null,
    stickyConfidence: 0,
    votes: {},
  };
}

/** Language to send to ASR for this take. */
export function outgoingLanguage(
  state: LanguageLockState,
  lockEnabled: boolean,
): string {
  if (state.forced) return state.forced;
  if (lockEnabled && state.sticky) return state.sticky;
  return "";
}

/**
 * Update sticky lock from a detection result.
 * Requires reasonable confidence; prefers consistency across takes.
 */
export function observeLanguage(
  state: LanguageLockState,
  obs: LanguageObservation,
  opts: {
    lockEnabled: boolean;
    /** Optional allowlist; empty = any language. */
    preferred?: string[];
    minConfidence?: number;
  },
): LanguageLockState {
  if (state.forced) return state;
  if (!opts.lockEnabled) return state;

  let code = (obs.code || "").trim().toLowerCase();
  if (!code || code === "auto") return state;

  const preferred = (opts.preferred || [])
    .map((p) => p.trim().toLowerCase())
    .filter(Boolean);
  const conf =
    typeof obs.confidence === "number" && Number.isFinite(obs.confidence)
      ? Math.max(0, Math.min(1, obs.confidence))
      : 0.55;
  const minConf = opts.minConfidence ?? 0.42;

  // Soft remap into preferred set when Whisper confuses sister languages.
  if (preferred.length && !preferred.includes(code)) {
    const alts = CONFUSION_PREFER[code] || [];
    const hit = alts.find((a) => preferred.includes(a));
    if (hit) code = hit;
    else if (conf < 0.75) {
      // Low-confidence out-of-list detect — ignore.
      return state;
    }
  }

  if (conf < minConf) return state;

  const votes = { ...state.votes };
  votes[code] = (votes[code] || 0) + conf;

  // Already sticky: only switch on strong, repeated disagreement.
  if (state.sticky) {
    if (code === state.sticky) {
      return {
        ...state,
        stickyConfidence: Math.max(state.stickyConfidence, conf),
        votes,
      };
    }
    const challenger = votes[code] || 0;
    const incumbent = votes[state.sticky] || state.stickyConfidence;
    if (challenger >= incumbent + 0.85 && conf >= 0.72) {
      return {
        ...state,
        sticky: code,
        stickyConfidence: conf,
        votes,
      };
    }
    return { ...state, votes };
  }

  // Lock on first decent detection, or when preferred list matches.
  const preferHit = preferred.length === 0 || preferred.includes(code);
  if (preferHit && (conf >= 0.5 || (votes[code] || 0) >= 0.9)) {
    return {
      ...state,
      sticky: code,
      stickyConfidence: conf,
      votes,
    };
  }
  return { ...state, votes };
}

export function scriptFamilyForLang(code: string): ScriptFamily | null {
  const c = (code || "").trim().toLowerCase();
  return LANG_SCRIPT[c] || null;
}

function letterScript(ch: string): ScriptFamily | null {
  for (const fam of [
    "arabic",
    "devanagari",
    "cjk",
    "cyrillic",
    "latin",
  ] as ScriptFamily[]) {
    if (SCRIPT_RE[fam].test(ch)) return fam;
  }
  if (/\p{L}/u.test(ch)) return "other";
  return null;
}

/** Count letter chars per script family. */
export function scriptHistogram(text: string): Record<ScriptFamily, number> {
  const hist: Record<ScriptFamily, number> = {
    latin: 0,
    arabic: 0,
    devanagari: 0,
    cjk: 0,
    cyrillic: 0,
    other: 0,
  };
  for (const ch of text) {
    const fam = letterScript(ch);
    if (fam) hist[fam] += 1;
  }
  return hist;
}

/**
 * Strip letters that don't belong to the locked language's script.
 * Keeps digits, punctuation, and (optionally) short Latin command tokens.
 */
export function enforceLanguageScript(
  text: string,
  language: string,
  opts?: { keepLatinCommands?: boolean; commandPhrases?: string[] },
): string {
  const fam = scriptFamilyForLang(language);
  if (!fam || !text) return text;

  const hist = scriptHistogram(text);
  const total =
    hist.latin +
    hist.arabic +
    hist.devanagari +
    hist.cjk +
    hist.cyrillic +
    hist.other;
  if (total < 4) return text;

  const primaryCount = hist[fam];
  // Already clean enough.
  if (primaryCount / total >= 0.92) return text;

  const keepCommands = Boolean(opts?.keepLatinCommands);
  const commandSet = new Set(
    (opts?.commandPhrases || []).map((p) => p.toLowerCase()),
  );

  // Token-wise: drop foreign-script tokens; keep primary + shared.
  const parts = text.split(/(\s+)/);
  const out: string[] = [];
  for (const part of parts) {
    if (!part || /^\s+$/.test(part)) {
      out.push(part);
      continue;
    }
    const tokenHist = scriptHistogram(part);
    const tokenLetters =
      tokenHist.latin +
      tokenHist.arabic +
      tokenHist.devanagari +
      tokenHist.cjk +
      tokenHist.cyrillic +
      tokenHist.other;
    if (tokenLetters === 0) {
      out.push(part);
      continue;
    }
    const primary = tokenHist[fam];
    if (primary / tokenLetters >= 0.5) {
      // Clean mixed token down to allowed chars.
      out.push(filterChars(part, fam));
      continue;
    }
    // Foreign token — keep short Latin voice-command words when enabled.
    if (
      keepCommands &&
      fam !== "latin" &&
      tokenHist.latin === tokenLetters &&
      commandSet.has(part.toLowerCase().replace(/[^\p{L}]/gu, ""))
    ) {
      out.push(part);
      continue;
    }
    if (
      keepCommands &&
      fam !== "latin" &&
      tokenHist.latin === tokenLetters &&
      part.length <= 3
    ) {
      // tiny latin crumbs (a, I) — drop
      continue;
    }
    // Drop foreign token entirely.
  }

  return out
    .join("")
    .replace(/[^\S\n]{2,}/g, " ")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

function filterChars(text: string, fam: ScriptFamily): string {
  let out = "";
  for (const ch of text) {
    if (KEEP_RE.test(ch)) {
      out += ch;
      continue;
    }
    const s = letterScript(ch);
    if (!s || s === fam) out += ch;
  }
  return out;
}

/** Human label for overlay / debug. */
export function languageLabel(code: string): string {
  const c = (code || "").trim().toLowerCase();
  const labels: Record<string, string> = {
    en: "English",
    ur: "Urdu",
    ar: "Arabic",
    fa: "Persian",
    hi: "Hindi",
    zh: "Chinese",
    ja: "Japanese",
    ko: "Korean",
    ru: "Russian",
    es: "Spanish",
    fr: "French",
    de: "German",
  };
  return labels[c] || c.toUpperCase();
}
