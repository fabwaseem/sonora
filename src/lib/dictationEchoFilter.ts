/**
 * Drop Whisper "dictionary echo" — when the model regurgitates the prompt
 * boost words instead of real speech. Ported from OpenWhispr dictionaryEchoFilter.
 */

function normalize(s: string): string {
  return s
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s]/gu, "")
    .replace(/\s+/g, " ")
    .trim();
}

/** True when transcript looks like it only echoes the dictionary prompt. */
export function matchesDictionaryPrompt(
  text: string,
  dictionaryPrompt: string,
): boolean {
  if (!text || !dictionaryPrompt) return false;

  const normalizedText = normalize(text);
  const normalizedPrompt = normalize(dictionaryPrompt);
  if (!normalizedText || !normalizedPrompt) return false;
  if (normalizedText === normalizedPrompt) return true;

  const dictWords = new Set(normalizedPrompt.split(" ").filter(Boolean));
  const uniqueTextWords = new Set(normalizedText.split(" ").filter(Boolean));
  if (!dictWords.size || !uniqueTextWords.size) return false;

  let matchCount = 0;
  for (const word of uniqueTextWords) {
    if (dictWords.has(word)) matchCount += 1;
  }

  const textComposition = matchCount / uniqueTextWords.size;
  const dictionaryUsage = matchCount / dictWords.size;
  return textComposition >= 0.9 && dictionaryUsage >= 0.7;
}
