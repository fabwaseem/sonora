/**
 * Transcript polish for live dictation — adapted from VoiceLatch postprocess
 * (fillers, boundary-guarded spoken commands, dictionary replacements, tidy).
 */

import {
  applySpokenPunctuation,
  scrubDictationText,
} from "@/lib/dictationPrefs";
import type { DictationDictionary } from "@/lib/dictationStore";

const ANNOTATION = /\[[^\]]{0,40}\]|\([^)]{0,40}\)|♪+/g;
const FILLERS = /(?:^|\s)(?:um+|uh+|erm+|uhm+|hm+|mhm+)([,.!?;:]?)(?=\s|$)/gi;

const SPOKEN_COMMANDS: { re: RegExp; out: string }[] = [
  { re: /(^|[.,;:!?…—-]\s*)new line[.,]?(?=\s|$)/gi, out: "$1\n" },
  { re: /(^|[.,;:!?…—-]\s*)new paragraph[.,]?(?=\s|$)/gi, out: "$1\n\n" },
  { re: /(^|[.,;:!?…—-]\s*)bullet point[.,]?[^\S\n]*/gi, out: "$1\n• " },
];

function escapeRegex(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function tidy(text: string): string {
  return text
    .replace(/[^\S\n]+/g, " ")
    .replace(/ ?\n ?/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .replace(/ ([,.!?;:])/g, "$1")
    .replace(/([,.!?;:])(?=[\p{L}\p{N}])/gu, "$1 ")
    .replace(/,[ ]*,+/g, ",")
    .replace(/^[ ,.;:]+/, "")
    .trim();
}

function capitalize(text: string): string {
  return text.replace(
    /(^|\n)(• )?(\p{Ll})/gu,
    (_m, brk: string, bullet: string | undefined, ch: string) =>
      brk + (bullet || "") + ch.toUpperCase(),
  );
}

export function applyReplacements(
  text: string,
  rules: { from: string; to: string }[] | undefined,
): string {
  if (!Array.isArray(rules)) return text;
  let out = text;
  for (const rule of rules) {
    if (!rule?.from || typeof rule.to !== "string") continue;
    const from = String(rule.from).trim();
    if (!from) continue;
    const wordLike = /^[\p{L}\p{N}' -]+$/u.test(from);
    const pattern = wordLike
      ? new RegExp(
          `(?<![\\p{L}\\p{N}])${escapeRegex(from)}(?![\\p{L}\\p{N}])`,
          "giu",
        )
      : new RegExp(escapeRegex(from), "gi");
    out = out.replace(pattern, rule.to);
  }
  return out;
}

export function applySpokenCommands(text: string): string {
  let out = text;
  for (const cmd of SPOKEN_COMMANDS) out = out.replace(cmd.re, cmd.out);
  return out;
}

export interface PolishOpts {
  removeFillers?: boolean;
  spokenCommands?: boolean;
  autoCapitalize?: boolean;
  /** Legacy spoken punctuation (period/comma words) — applied carefully */
  autoPunctuation?: boolean;
  dictionary?: DictationDictionary;
  speechRatio?: number;
}

/** Clean a raw Whisper transcript for injection. */
export function polishTranscript(raw: string, opts: PolishOpts = {}): string {
  if (typeof raw !== "string") return "";
  let text = raw.replace(ANNOTATION, " ");
  text = text.replace(/\s*\n+\s*/g, " ");
  text = tidy(text);
  if (!text) return "";

  text = scrubDictationText(text, opts.speechRatio ?? 1);
  if (!text) return "";

  if (opts.removeFillers) {
    text = text.replace(FILLERS, (_m, punct: string) => (punct ? punct : " "));
    text = tidy(text);
  }

  if (opts.spokenCommands) {
    text = applySpokenCommands(text);
  } else if (opts.autoPunctuation) {
    text = applySpokenPunctuation(text);
  }

  text = applyReplacements(text, opts.dictionary?.replacements);
  text = tidy(text);
  if (!text) return "";
  if (opts.autoCapitalize !== false) text = capitalize(text);
  return text;
}

export function boostPrompt(words: string[]): string {
  const seen = new Set<string>();
  const list: string[] = [];
  for (const w of words) {
    const t = w.trim();
    if (!t) continue;
    const key = t.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    list.push(t);
    if (list.length >= 80) break;
  }
  if (!list.length) return "";
  const joined = list.join(", ");
  return joined.length > 800 ? joined.slice(0, 800) : joined;
}
