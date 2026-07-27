/** Protect code / URLs / paths from being rewritten away by cleanup. */
export function passesGuards(original: string, cleaned: string): boolean {
  const protect = [
    ...original.matchAll(/https?:\/\/\S+/gi),
    ...original.matchAll(/\b[A-Za-z]:\\[^\s]+/g),
    ...original.matchAll(/\/[\w./-]{3,}/g),
    ...original.matchAll(/`[^`]+`/g),
  ].map((m) => m[0]!);

  for (const token of protect) {
    if (token.length < 4) continue;
    if (!cleaned.includes(token)) return false;
  }
  return true;
}
