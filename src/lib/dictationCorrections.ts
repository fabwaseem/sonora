/**
 * Learn personal-dictionary corrections from from→to edits.
 * Algorithm adapted from OpenWhispr correctionLearner (word-level LCS).
 */

function editDistance(a: string, b: string): number {
  const m = a.length;
  const n = b.length;
  const dp: number[][] = Array.from({ length: m + 1 }, () =>
    Array(n + 1).fill(0),
  );
  for (let i = 0; i <= m; i++) dp[i]![0] = i;
  for (let j = 0; j <= n; j++) dp[0]![j] = j;
  for (let i = 1; i <= m; i++) {
    for (let j = 1; j <= n; j++) {
      if (a[i - 1] === b[j - 1]) {
        dp[i]![j] = dp[i - 1]![j - 1]!;
      } else {
        dp[i]![j] =
          1 + Math.min(dp[i - 1]![j]!, dp[i]![j - 1]!, dp[i - 1]![j - 1]!);
      }
    }
  }
  return dp[m]![n]!;
}

function tokenize(text: string): string[] {
  return text
    .split(/\s+/)
    .map((w) => w.replace(/^[^\p{L}\p{N}_]+|[^\p{L}\p{N}_]+$/gu, ""))
    .filter((w) => w.length > 0);
}

function findSubstitutions(
  origWords: string[],
  editedWords: string[],
): [string, string][] {
  const m = origWords.length;
  const n = editedWords.length;
  const dp: number[][] = Array.from({ length: m + 1 }, () =>
    Array(n + 1).fill(0),
  );
  for (let i = 1; i <= m; i++) {
    for (let j = 1; j <= n; j++) {
      if (origWords[i - 1]!.toLowerCase() === editedWords[j - 1]!.toLowerCase()) {
        dp[i]![j] = dp[i - 1]![j - 1]! + 1;
      } else {
        dp[i]![j] = Math.max(dp[i - 1]![j]!, dp[i]![j - 1]!);
      }
    }
  }

  const aligned: [string | null, string | null][] = [];
  let i = m;
  let j = n;
  while (i > 0 || j > 0) {
    if (
      i > 0 &&
      j > 0 &&
      origWords[i - 1]!.toLowerCase() === editedWords[j - 1]!.toLowerCase()
    ) {
      aligned.unshift([origWords[i - 1]!, editedWords[j - 1]!]);
      i -= 1;
      j -= 1;
    } else if (j > 0 && (i === 0 || dp[i]![j - 1]! >= dp[i - 1]![j]!)) {
      aligned.unshift([null, editedWords[j - 1]!]);
      j -= 1;
    } else {
      aligned.unshift([origWords[i - 1]!, null]);
      i -= 1;
    }
  }

  const subs: [string, string][] = [];
  for (let k = 0; k < aligned.length - 1; k++) {
    const [origW, editW] = aligned[k]!;
    const [nextOrigW, nextEditW] = aligned[k + 1]!;
    if (origW !== null && editW === null && nextOrigW === null && nextEditW !== null) {
      subs.push([origW, nextEditW]);
    }
  }
  return subs;
}

export type LearnedCorrection = { from: string; to: string };

/**
 * Extract word substitutions from an original vs edited transcript.
 * Filters rewrites and already-known dictionary entries.
 */
export function extractCorrections(
  originalText: string,
  editedText: string,
  existingDictionary: string[] = [],
): LearnedCorrection[] {
  if (!originalText || !editedText) return [];
  if (originalText === editedText) return [];

  const origWords = tokenize(originalText);
  const editedWords = tokenize(editedText);
  if (!origWords.length || !editedWords.length) return [];

  const subs = findSubstitutions(origWords, editedWords);
  if (!subs.length) return [];
  if (subs.length > origWords.length * 0.5) return []; // rewrite, not correction

  const known = new Set(existingDictionary.map((w) => w.toLowerCase()));
  const out: LearnedCorrection[] = [];

  for (const [from, to] of subs) {
    if (from.toLowerCase() === to.toLowerCase()) continue;
    if (to.length < 3) continue;
    const maxLen = Math.max(from.length, to.length);
    if (editDistance(from.toLowerCase(), to.toLowerCase()) / maxLen > 0.65) {
      continue;
    }
    if (known.has(to.toLowerCase())) continue;
    out.push({ from, to });
    known.add(to.toLowerCase());
  }
  return out;
}
