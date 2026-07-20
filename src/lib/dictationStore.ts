/** Dictation history, dictionary, and aggregate stats (VoiceLatch-inspired). */

const HISTORY_KEY = "vs.dictation.history";
const DICT_KEY = "vs.dictation.dictionary";
const HISTORY_MAX = 2000;
const HISTORY_MAX_TEXT = 5000;

export type DictationHistoryStatus = "injected" | "copied" | "failed" | "empty";

export interface DictationHistoryEntry {
  id: string;
  ts: number;
  text: string;
  durationMs: number;
  words: number;
  wpm: number;
  app: string;
  engine: string;
  procMs: number;
  status: DictationHistoryStatus;
}

export interface DictationDictionary {
  boostWords: string[];
  replacements: { from: string; to: string }[];
}

export interface DictationStats {
  totalWords: number;
  sessions: number;
  avgWpm: number;
  streak: number;
  savedMin: number;
  last7: { day: string; words: number }[];
}

export const EMPTY_DICTIONARY: DictationDictionary = {
  boostWords: [],
  replacements: [],
};

function readJson<T>(key: string, fallback: T): T {
  try {
    const raw = localStorage.getItem(key);
    if (!raw) return fallback;
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

function writeJson(key: string, data: unknown): void {
  try {
    localStorage.setItem(key, JSON.stringify(data));
  } catch {
    /* quota / private mode */
  }
}

export function countWords(text: string): number {
  if (!text) return 0;
  const m = text.match(/[\p{L}\p{N}]+(?:['’-][\p{L}\p{N}]+)*/gu);
  return m ? m.length : 0;
}

export function readHistory(): DictationHistoryEntry[] {
  const list = readJson<DictationHistoryEntry[]>(HISTORY_KEY, []);
  return Array.isArray(list) ? list : [];
}

export function writeHistory(entries: DictationHistoryEntry[]): void {
  writeJson(HISTORY_KEY, entries.slice(0, HISTORY_MAX));
}

export function addHistoryEntry(
  partial: Omit<DictationHistoryEntry, "id" | "ts"> & { ts?: number },
): DictationHistoryEntry {
  const entry: DictationHistoryEntry = {
    id: `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
    ts: partial.ts ?? Date.now(),
    text: String(partial.text || "").slice(0, HISTORY_MAX_TEXT),
    durationMs: partial.durationMs | 0,
    words: partial.words | 0,
    wpm: partial.wpm | 0,
    app: String(partial.app || "").slice(0, 80),
    engine: partial.engine || "",
    procMs: partial.procMs | 0,
    status: partial.status,
  };
  const next = [entry, ...readHistory()].slice(0, HISTORY_MAX);
  writeHistory(next);
  return entry;
}

export function deleteHistoryEntry(id: string): void {
  writeHistory(readHistory().filter((e) => e.id !== id));
}

export function clearHistory(): void {
  writeHistory([]);
}

export function readDictionary(): DictationDictionary {
  const d = readJson<Partial<DictationDictionary>>(DICT_KEY, {});
  return {
    boostWords: Array.isArray(d.boostWords)
      ? d.boostWords.map(String).filter(Boolean).slice(0, 200)
      : [],
    replacements: Array.isArray(d.replacements)
      ? d.replacements
          .filter((r) => r && r.from && typeof r.to === "string")
          .map((r) => ({
            from: String(r.from).slice(0, 80),
            to: String(r.to).slice(0, 200),
          }))
          .slice(0, 200)
      : [],
  };
}

export function writeDictionary(dict: DictationDictionary): DictationDictionary {
  const next: DictationDictionary = {
    boostWords: (dict.boostWords || [])
      .map((w) => String(w).trim())
      .filter(Boolean)
      .slice(0, 200),
    replacements: (dict.replacements || [])
      .filter((r) => r && r.from && typeof r.to === "string")
      .map((r) => ({
        from: String(r.from).slice(0, 80),
        to: String(r.to).slice(0, 200),
      }))
      .slice(0, 200),
  };
  writeJson(DICT_KEY, next);
  return next;
}

export function computeStats(
  history: DictationHistoryEntry[] = readHistory(),
): DictationStats {
  const ok = history.filter(
    (e) => e.status === "injected" || e.status === "copied",
  );
  const totalWords = ok.reduce((s, e) => s + (e.words || 0), 0);
  const totalMs = ok.reduce((s, e) => s + (e.durationMs || 0), 0);
  const avgWpm =
    totalMs > 0 ? Math.round(totalWords / (totalMs / 60000)) : 0;

  const days = new Set(ok.map((e) => new Date(e.ts).toDateString()));
  let streak = 0;
  const d = new Date();
  if (!days.has(d.toDateString())) d.setDate(d.getDate() - 1);
  while (days.has(d.toDateString())) {
    streak += 1;
    d.setDate(d.getDate() - 1);
  }

  const typingMin = totalWords / 40;
  const savedMin = Math.max(0, Math.round(typingMin - totalMs / 60000));

  const dayMs = 24 * 3600 * 1000;
  const today0 = new Date();
  today0.setHours(0, 0, 0, 0);
  const last7 = Array.from({ length: 7 }, (_, i) => {
    const start = today0.getTime() - (6 - i) * dayMs;
    const words = ok
      .filter((e) => e.ts >= start && e.ts < start + dayMs)
      .reduce((s, e) => s + (e.words || 0), 0);
    return {
      day: new Date(start).toLocaleDateString(undefined, { weekday: "short" }),
      words,
    };
  });

  return { totalWords, sessions: ok.length, avgWpm, streak, savedMin, last7 };
}

export function historyToTxt(entries: DictationHistoryEntry[]): string {
  return entries
    .map((e) => {
      const when = new Date(e.ts).toLocaleString();
      const meta = [e.app, e.words ? `${e.words} words` : null, e.status]
        .filter(Boolean)
        .join(" · ");
      return `[${when}] ${meta}\n${e.text}\n`;
    })
    .join("\n");
}

export function historyToCsv(entries: DictationHistoryEntry[]): string {
  const cell = (v: unknown) => {
    const s = String(v ?? "");
    return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  };
  const header = "timestamp,app,words,wpm,status,engine,text";
  const rows = entries.map((e) =>
    [new Date(e.ts).toISOString(), e.app, e.words, e.wpm, e.status, e.engine, e.text]
      .map(cell)
      .join(","),
  );
  return `\uFEFF${[header, ...rows].join("\r\n")}`;
}

/** Notify UI that history/stats changed. */
export const DICTATION_STORE_EVENT = "vs.dictation.store";

export function notifyStoreChanged(): void {
  window.dispatchEvent(new Event(DICTATION_STORE_EVENT));
}
