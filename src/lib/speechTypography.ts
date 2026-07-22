/**
 * Speech-editor typography: script detection, language→font mapping,
 * and optional Google Fonts loading (system stacks always work offline).
 */

import { useEffect, useMemo } from "react";
import {
  dirForSpeech,
  isRtlLanguage,
  normalizeLangCode,
  type TextDir,
} from "@/lib/textDirection";

export type SpeechScript =
  | "latin"
  | "urdu"
  | "arabic"
  | "hebrew"
  | "cjk"
  | "devanagari"
  | "bengali"
  | "gurmukhi"
  | "gujarati"
  | "oriya"
  | "tamil"
  | "telugu"
  | "kannada"
  | "malayalam"
  | "sinhala"
  | "thai"
  | "lao"
  | "khmer"
  | "myanmar"
  | "ethiopic"
  | "armenian"
  | "georgian"
  | "greek"
  | "cyrillic";

/** Primary-tag → writing system for speech text fields. */
const LANG_TO_SCRIPT: Record<string, SpeechScript> = {
  // Arabic-script family
  ur: "urdu",
  skr: "urdu",
  bal: "urdu",
  ar: "arabic",
  fa: "arabic",
  ps: "arabic",
  ku: "arabic",
  ckb: "arabic",
  sd: "arabic",
  ug: "arabic",
  // Hebrew
  he: "hebrew",
  iw: "hebrew",
  yi: "hebrew",
  // CJK
  zh: "cjk",
  ja: "cjk",
  ko: "cjk",
  yue: "cjk",
  // Indic
  hi: "devanagari",
  mr: "devanagari",
  ne: "devanagari",
  sa: "devanagari",
  bn: "bengali",
  as: "bengali",
  pa: "gurmukhi",
  gu: "gujarati",
  or: "oriya",
  ta: "tamil",
  te: "telugu",
  kn: "kannada",
  ml: "malayalam",
  si: "sinhala",
  // SE Asia
  th: "thai",
  lo: "lao",
  km: "khmer",
  my: "myanmar",
  // Other
  am: "ethiopic",
  ti: "ethiopic",
  hy: "armenian",
  ka: "georgian",
  el: "greek",
  // Cyrillic (Manrope covers most; stack still helps)
  ru: "cyrillic",
  uk: "cyrillic",
  bg: "cyrillic",
  sr: "cyrillic",
  mk: "cyrillic",
  be: "cyrillic",
  kk: "cyrillic",
  ky: "cyrillic",
  uz: "cyrillic",
  mn: "cyrillic",
  tg: "cyrillic",
};

/**
 * Urdu-specific Arabic-block letters (vs generic Arabic / Persian).
 * Used when language is Auto and we only have the text.
 */
const URDU_MARK =
  /[\u0679\u067A\u067B\u067C\u067D\u067E\u067F\u0680\u0681\u0682\u0683\u0684\u0685\u0686\u0687\u0688\u0689\u068A\u068B\u068C\u068D\u068E\u068F\u0690\u0691\u0692\u0693\u0694\u0695\u0696\u0697\u0698\u0699\u06A9\u06AA\u06AB\u06AC\u06AD\u06AE\u06AF\u06B0\u06B1\u06B2\u06B3\u06B4\u06B5\u06B6\u06B7\u06B8\u06B9\u06BA\u06BB\u06BC\u06BD\u06BE\u06BF\u06C0\u06C1\u06C2\u06C3\u06C4\u06C5\u06C6\u06C7\u06C8\u06C9\u06CA\u06CB\u06CC\u06CD\u06CE\u06CF\u06D0\u06D1\u06D2\u06D3\u06D4]/;

const ARABIC_BLOCK = /[\u0600-\u06FF\u0750-\u077F\u08A0-\u08FF\uFB50-\uFDFF\uFE70-\uFEFF]/;
const HEBREW_BLOCK = /[\u0590-\u05FF\uFB1D-\uFB4F]/;
const DEVANAGARI = /[\u0900-\u097F]/;
const BENGALI = /[\u0980-\u09FF]/;
const GURMUKHI = /[\u0A00-\u0A7F]/;
const GUJARATI = /[\u0A80-\u0AFF]/;
const ORIYA = /[\u0B00-\u0B7F]/;
const TAMIL = /[\u0B80-\u0BFF]/;
const TELUGU = /[\u0C00-\u0C7F]/;
const KANNADA = /[\u0C80-\u0CFF]/;
const MALAYALAM = /[\u0D00-\u0D7F]/;
const SINHALA = /[\u0D80-\u0DFF]/;
const THAI = /[\u0E00-\u0E7F]/;
const LAO = /[\u0E80-\u0EFF]/;
const MYANMAR = /[\u1000-\u109F]/;
const GEORGIAN = /[\u10A0-\u10FF]/;
const ETHIOPIC = /[\u1200-\u137F\u1380-\u139F\u2D80-\u2DDF]/;
const KHMER = /[\u1780-\u17FF]/;
const MONGOLIAN = /[\u1800-\u18AF]/;
const CJK =
  /[\u3040-\u30FF\u3400-\u4DBF\u4E00-\u9FFF\uF900-\uFAFF\uAC00-\uD7AF]/;
const ARMENIAN = /[\u0530-\u058F]/;
const GREEK = /[\u0370-\u03FF\u1F00-\u1FFF]/;
const CYRILLIC = /[\u0400-\u04FF\u0500-\u052F]/;

/** Google Fonts family query (lazy-loaded). CJK left to system fonts. */
const GOOGLE_FAMILY: Partial<Record<SpeechScript, string>> = {
  urdu: "Noto+Nastaliq+Urdu",
  arabic: "Noto+Naskh+Arabic:wght@400;500;600",
  hebrew: "Noto+Sans+Hebrew:wght@400;500;600",
  devanagari: "Noto+Sans+Devanagari:wght@400;500;600",
  bengali: "Noto+Sans+Bengali:wght@400;500;600",
  gurmukhi: "Noto+Sans+Gurmukhi:wght@400;500;600",
  gujarati: "Noto+Sans+Gujarati:wght@400;500;600",
  oriya: "Noto+Sans+Oriya:wght@400;500;600",
  tamil: "Noto+Sans+Tamil:wght@400;500;600",
  telugu: "Noto+Sans+Telugu:wght@400;500;600",
  kannada: "Noto+Sans+Kannada:wght@400;500;600",
  malayalam: "Noto+Sans+Malayalam:wght@400;500;600",
  sinhala: "Noto+Sans+Sinhala:wght@400;500;600",
  thai: "Noto+Sans+Thai:wght@400;500;600",
  lao: "Noto+Sans+Lao:wght@400;500;600",
  khmer: "Noto+Sans+Khmer:wght@400;500;600",
  myanmar: "Noto+Sans+Myanmar:wght@400;500;600",
  ethiopic: "Noto+Sans+Ethiopic:wght@400;500;600",
  armenian: "Noto+Sans+Armenian:wght@400;500;600",
  georgian: "Noto+Sans+Georgian:wght@400;500;600",
  greek: "Noto+Sans:wght@400;500;600",
};

const loadedFonts = new Set<string>();

export function scriptForLanguage(code?: string | null): SpeechScript | null {
  const c = normalizeLangCode(code);
  if (!c || c === "auto" || c === "all") return null;
  return LANG_TO_SCRIPT[c] ?? "latin";
}

/** Infer script from text when language is Auto / unknown. */
export function scriptFromText(text?: string | null): SpeechScript | null {
  const s = text ?? "";
  if (!s.trim()) return null;

  if (ARABIC_BLOCK.test(s)) {
    // Prefer Nastaliq when Urdu/Persian extended letters appear.
    if (URDU_MARK.test(s)) return "urdu";
    return "arabic";
  }
  if (HEBREW_BLOCK.test(s)) return "hebrew";
  if (DEVANAGARI.test(s)) return "devanagari";
  if (BENGALI.test(s)) return "bengali";
  if (GURMUKHI.test(s)) return "gurmukhi";
  if (GUJARATI.test(s)) return "gujarati";
  if (ORIYA.test(s)) return "oriya";
  if (TAMIL.test(s)) return "tamil";
  if (TELUGU.test(s)) return "telugu";
  if (KANNADA.test(s)) return "kannada";
  if (MALAYALAM.test(s)) return "malayalam";
  if (SINHALA.test(s)) return "sinhala";
  if (THAI.test(s)) return "thai";
  if (LAO.test(s)) return "lao";
  if (MYANMAR.test(s)) return "myanmar";
  if (KHMER.test(s)) return "khmer";
  if (ETHIOPIC.test(s)) return "ethiopic";
  if (ARMENIAN.test(s)) return "armenian";
  if (GEORGIAN.test(s)) return "georgian";
  if (CJK.test(s) || MONGOLIAN.test(s)) return "cjk";
  if (GREEK.test(s)) return "greek";
  if (CYRILLIC.test(s)) return "cyrillic";
  return "latin";
}

/**
 * Prefer explicit / detected language; fall back to sniffing text (Auto).
 */
export function resolveSpeechScript(opts: {
  language?: string | null;
  detected?: string | null;
  text?: string | null;
}): SpeechScript {
  const fromLang =
    scriptForLanguage(opts.language) ?? scriptForLanguage(opts.detected);
  if (fromLang) return fromLang;
  return scriptFromText(opts.text) ?? "latin";
}

export function speechTextClass(script: SpeechScript): string {
  if (script === "latin") return "speech-text";
  return `speech-text speech-text--${script}`;
}

/** Load a script’s web font once (no-op offline / already loaded). */
export function ensureSpeechFont(script: SpeechScript): void {
  if (typeof document === "undefined") return;
  if (script === "latin" || script === "cjk" || script === "cyrillic") return;
  const family = GOOGLE_FAMILY[script];
  if (!family || loadedFonts.has(family)) return;
  loadedFonts.add(family);

  const id = `sonora-speech-font-${script}`;
  if (document.getElementById(id)) return;

  const link = document.createElement("link");
  link.id = id;
  link.rel = "stylesheet";
  link.href = `https://fonts.googleapis.com/css2?family=${family}&display=swap`;
  document.head.appendChild(link);
}

export type SpeechFieldUi = {
  dir: TextDir;
  lang?: string;
  script: SpeechScript;
  className: string;
};

export function resolveSpeechFieldUi(opts: {
  language?: string | null;
  detected?: string | null;
  text?: string | null;
}): SpeechFieldUi {
  const script = resolveSpeechScript(opts);
  const langAttr =
    (opts.language ?? "").trim() ||
    (opts.detected ?? "").trim() ||
    undefined;

  return {
    dir: dirForSpeech(opts.language, opts.detected),
    lang: langAttr,
    script,
    className: speechTextClass(script),
  };
}

/** Resolve presentation + lazily load the matching web font. */
export function useSpeechFieldUi(opts: {
  language?: string | null;
  detected?: string | null;
  text?: string | null;
}): SpeechFieldUi {
  const language = opts.language ?? "";
  const detected = opts.detected ?? "";
  const text = opts.text ?? "";

  const ui = useMemo(
    () => resolveSpeechFieldUi({ language, detected, text }),
    [language, detected, text],
  );

  useEffect(() => {
    ensureSpeechFont(ui.script);
  }, [ui.script]);

  return ui;
}

export { dirForSpeech, isRtlLanguage, normalizeLangCode };
export type { TextDir };
