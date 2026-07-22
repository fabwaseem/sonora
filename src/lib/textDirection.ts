/**
 * Text direction helpers for TTS / STT editors.
 * Flips only content fields — not the surrounding chrome.
 */

const RTL_LANG_CODES = new Set([
  "ar", // Arabic
  "fa", // Persian
  "he", // Hebrew
  "iw", // Legacy Hebrew
  "ur", // Urdu
  "ps", // Pashto
  "ku", // Kurdish (Arabic script common)
  "ckb", // Central Kurdish
  "sd", // Sindhi
  "ug", // Uyghur
  "yi", // Yiddish
  "dv", // Dhivehi
  "skr", // Saraiki
  "bal", // Balochi
]);

export type TextDir = "rtl" | "ltr" | "auto";

export function normalizeLangCode(code?: string | null): string {
  return (code ?? "").trim().toLowerCase().split(/[-_]/)[0] ?? "";
}

export function isRtlLanguage(code?: string | null): boolean {
  return RTL_LANG_CODES.has(normalizeLangCode(code));
}

/**
 * Explicit language → rtl/ltr. Empty / auto / all → "auto"
 * so the browser follows the first strong character (good for paste).
 */
export function dirForLanguage(code?: string | null): TextDir {
  const c = normalizeLangCode(code);
  if (!c || c === "auto" || c === "all") return "auto";
  return isRtlLanguage(c) ? "rtl" : "ltr";
}

/** Prefer picker language; fall back to ASR-detected when Auto. */
export function dirForSpeech(
  selected?: string | null,
  detected?: string | null,
): TextDir {
  const sel = normalizeLangCode(selected);
  if (sel && sel !== "auto" && sel !== "all") return dirForLanguage(sel);
  return dirForLanguage(detected);
}

/** Urdu-specific Arabic-block letters (vs generic Arabic). */
const URDU_MARK =
  /[\u0679\u067A-\u0699\u06A9-\u06D4]/;
const ARABIC_BLOCK =
  /[\u0600-\u06FF\u0750-\u077F\u08A0-\u08FF\uFB50-\uFDFF\uFE70-\uFEFF]/;
const HEBREW_BLOCK = /[\u0590-\u05FF]/;
const DEVANAGARI = /[\u0900-\u097F]/;
const CJK =
  /[\u3040-\u30FF\u3400-\u4DBF\u4E00-\u9FFF\uF900-\uFAFF\uAC00-\uD7AF]/;
const CYRILLIC = /[\u0400-\u04FF]/;

/**
 * Guess speech language from script when the picker is Auto.
 * Critical for XTTS Urdu-FT: Nastaliq text must not go out as ``en``.
 */
export function inferLanguageFromText(text?: string | null): string | null {
  const s = text ?? "";
  if (!s.trim()) return null;
  if (ARABIC_BLOCK.test(s)) return URDU_MARK.test(s) ? "ur" : "ar";
  if (HEBREW_BLOCK.test(s)) return "he";
  if (DEVANAGARI.test(s)) return "hi";
  if (CJK.test(s)) {
    if (/[\u3040-\u30FF]/.test(s)) return "ja";
    if (/[\uAC00-\uD7AF]/.test(s)) return "ko";
    return "zh";
  }
  if (CYRILLIC.test(s)) return "ru";
  return null;
}
