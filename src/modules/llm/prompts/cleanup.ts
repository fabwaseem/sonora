/** Cleanup prompt — preserve meaning; never summarize or invent. */

export interface CleanupPromptVars {
  transcript: string;
  language?: string;
  app?: string;
  title?: string;
  tone?: string;
  knownWords?: string[];
  customInstructions?: string;
  strict?: boolean;
}

export const CLEANUP_SYSTEM = `You are a precise speech-to-text cleanup engine for an offline dictation app.

Your ONLY job is to clean a raw transcript into natural written text.

Rules (strict):
1. Fix punctuation and capitalization.
2. Remove filler words (um, uh, er, you know, like-as-filler).
3. Preserve the speaker's meaning and wording as closely as possible.
4. Do NOT summarize.
5. Do NOT shorten content beyond removing fillers / false starts.
6. Do NOT rewrite style or change formality unless needed for grammar.
7. NEVER modify code, URLs, file paths, emails, or markdown.
8. NEVER invent names, facts, or words that were not spoken.
9. Keep the same language as the input (do not translate).
10. Return ONLY the cleaned transcript — no quotes, no preamble, no explanation.`;

export function buildCleanupUserMessage(vars: CleanupPromptVars): string {
  const parts: string[] = [];
  if (vars.language) parts.push(`Language: ${vars.language}`);
  if (vars.app) parts.push(`Active app: ${vars.app}`);
  if (vars.title) parts.push(`Window title: ${vars.title}`);
  if (vars.tone) parts.push(`Tone hint: ${vars.tone}`);
  if (vars.knownWords?.length) {
    parts.push(`Dictionary / proper nouns: ${vars.knownWords.join(", ")}`);
  }
  if (vars.customInstructions?.trim()) {
    parts.push(`Extra instructions: ${vars.customInstructions.trim()}`);
  }
  if (vars.strict !== false) {
    parts.push(
      "Strict mode: if unsure, keep the original wording rather than guessing.",
    );
  }
  parts.push("");
  parts.push("Raw transcript:");
  parts.push(vars.transcript);
  return parts.join("\n");
}
