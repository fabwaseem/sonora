import { useEffect, useMemo, useState } from "react";
import {
  BookOpenText,
  ClockCounterClockwise,
  Export,
  GearSix,
  MagnifyingGlass,
  Plus,
  Trash,
  Waveform,
} from "@phosphor-icons/react";
import { AnimatePresence } from "motion/react";
import { Button } from "@/components/ui/button";
import { HotkeyCapture } from "@/components/HotkeyCapture";
import { Select } from "@/components/ui/select";
import { StudioFade } from "@/components/ui/studio-fade";
import { dictation } from "@/lib/dictation";
import { type DictationPrefs } from "@/lib/dictationPrefs";
import {
  bumpWordScore,
  clearHistory,
  computeStats,
  deleteHistoryEntry,
  DICTATION_STORE_EVENT,
  historyToCsv,
  historyToTxt,
  learnReplacement,
  readDictionary,
  readHistory,
  writeDictionary,
  type DictationDictionary,
  type DictationHistoryEntry,
  type DictationStats,
} from "@/lib/dictationStore";
import { probeOllama } from "@/lib/dictationCleanup";
import {
  voiceCommandsByCategory,
  type VoiceCommandCategory,
} from "@/lib/dictationVoiceCommands";
import { cn } from "@/lib/utils";

const VOICE_CAT_LABELS: Record<VoiceCommandCategory, string> = {
  format: "Format",
  punctuation: "Punctuation",
  edit: "Edit",
  select: "Selection",
  nav: "Navigation",
};

type Tab = "home" | "history" | "dictionary" | "settings";

const TABS: { id: Tab; label: string; icon: typeof Waveform }[] = [
  { id: "home", label: "Home", icon: Waveform },
  { id: "history", label: "History", icon: ClockCounterClockwise },
  { id: "dictionary", label: "Dictionary", icon: BookOpenText },
  { id: "settings", label: "Settings", icon: GearSix },
];

interface DictationScreenProps {
  asrModels?: { name: string; display_name: string; downloaded: boolean }[];
  asrLanguages?: { code: string; label?: string; name?: string }[];
}

function greeting(): string {
  const h = new Date().getHours();
  if (h < 12) return "Good morning";
  if (h < 18) return "Good afternoon";
  return "Good evening";
}

function relativeTime(ts: number): string {
  const s = Math.round((Date.now() - ts) / 1000);
  if (s < 60) return "just now";
  if (s < 3600) return `${Math.floor(s / 60)}m ago`;
  if (s < 86400) return `${Math.floor(s / 3600)}h ago`;
  return new Date(ts).toLocaleDateString();
}

function WeekChart({ last7 }: { last7: DictationStats["last7"] }) {
  const max = Math.max(1, ...last7.map((d) => d.words));
  return (
    <div className="flex h-28 items-end gap-2">
      {last7.map((d) => (
        <div key={d.day} className="flex min-w-0 flex-1 flex-col items-center gap-1.5">
          <div className="flex h-20 w-full items-end justify-center">
            <div
              className="w-full max-w-[28px] rounded-t-md bg-[var(--color-accent)]/80 transition-[height]"
              style={{ height: `${Math.max(4, (d.words / max) * 100)}%` }}
              title={`${d.words} words`}
            />
          </div>
          <span className="text-[10px] text-[var(--color-faint)]">{d.day}</span>
        </div>
      ))}
    </div>
  );
}

export function DictationScreen({
  asrModels = [],
  asrLanguages = [],
}: DictationScreenProps) {
  const [tab, setTab] = useState<Tab>("home");
  const [prefs, setPrefs] = useState<DictationPrefs>(() => dictation.getPrefs());
  const [history, setHistory] = useState<DictationHistoryEntry[]>(() =>
    readHistory(),
  );
  const [dict, setDict] = useState<DictationDictionary>(() => readDictionary());
  const [query, setQuery] = useState("");
  const [boostInput, setBoostInput] = useState("");
  const [fromInput, setFromInput] = useState("");
  const [toInput, setToInput] = useState("");
  const [status, setStatus] = useState(() => dictation.getStatus());
  const [expanded, setExpanded] = useState<string | null>(null);

  useEffect(() => {
    return dictation.subscribe(setStatus);
  }, []);

  useEffect(() => {
    const sync = () => {
      setHistory(readHistory());
      setDict(readDictionary());
      setPrefs(dictation.getPrefs());
    };
    window.addEventListener(DICTATION_STORE_EVENT, sync);
    const onFocus = () => setPrefs(dictation.getPrefs());
    window.addEventListener("focus", onFocus);
    return () => {
      window.removeEventListener(DICTATION_STORE_EVENT, sync);
      window.removeEventListener("focus", onFocus);
    };
  }, []);

  // Keep header badge in sync with live dictation status / prefs.
  useEffect(() => {
    setPrefs(dictation.getPrefs());
  }, [status.phase]);

  const stats = useMemo(() => computeStats(history), [history]);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return history;
    return history.filter(
      (e) =>
        e.text.toLowerCase().includes(q) ||
        e.app.toLowerCase().includes(q) ||
        e.status.includes(q),
    );
  }, [history, query]);

  const patch = (partial: Partial<DictationPrefs>) => {
    const next = { ...prefs, ...partial };
    setPrefs(next);
    dictation.updatePrefs(next);
  };

  const saveDict = (next: DictationDictionary) => {
    const written = writeDictionary(next);
    setDict(written);
    dictation.refreshDictionary();
  };

  const exportHistory = (kind: "txt" | "csv") => {
    const body = kind === "csv" ? historyToCsv(history) : historyToTxt(history);
    const blob = new Blob([body], {
      type: kind === "csv" ? "text/csv;charset=utf-8" : "text/plain;charset=utf-8",
    });
    const a = document.createElement("a");
    a.href = URL.createObjectURL(blob);
    a.download = `sonora-dictation.${kind}`;
    a.click();
    URL.revokeObjectURL(a.href);
  };

  const modelOptions = [
    { value: "", label: "Active studio model" },
    ...asrModels
      .filter((m) => m.downloaded)
      .map((m) => ({ value: m.name, label: m.display_name })),
  ];

  const langOptions = [
    { value: "", label: "Auto-detect (robust, session lock)" },
    ...(asrLanguages.length
      ? asrLanguages.map((l) => ({
          value: l.code,
          label: l.label || l.name || l.code,
        }))
      : [
          { value: "en", label: "English" },
          { value: "ur", label: "Urdu" },
          { value: "hi", label: "Hindi" },
        ]),
  ];

  const hintOptions = [
    { value: "en", label: "English" },
    { value: "ur", label: "Urdu" },
    { value: "hi", label: "Hindi" },
    { value: "ar", label: "Arabic" },
    { value: "fa", label: "Persian" },
    { value: "es", label: "Spanish" },
    { value: "fr", label: "French" },
    { value: "de", label: "German" },
    { value: "zh", label: "Chinese" },
    { value: "ja", label: "Japanese" },
  ];

  const activeIdx = TABS.findIndex((t) => t.id === tab);

  return (
    <StudioFade
      id="dictation"
      className="flex min-h-0 min-w-0 flex-1 flex-col rounded-[var(--radius-xl)] bg-[var(--color-surface)]"
    >
    <section className="flex min-h-0 flex-1 flex-col">
      <header className="flex flex-wrap items-center justify-between gap-3 px-5 pt-4 pb-3">
        <div>
          <h1 className="text-[18px] font-semibold tracking-tight text-[var(--color-fg)]">
            Dictation
          </h1>
          <p className="mt-0.5 text-[12px] text-[var(--color-muted)]">
            Global voice typing — speak anywhere Windows is focused.
          </p>
        </div>
        <button
          type="button"
          role="switch"
          aria-checked={prefs.enabled}
          title={prefs.enabled ? "Disable dictation" : "Enable dictation"}
          onClick={() => patch({ enabled: !prefs.enabled })}
          className={cn(
            "rounded-full px-3 py-1.5 text-[11px] font-medium transition-colors",
            prefs.enabled
              ? "bg-[var(--color-success)]/15 text-[var(--color-success)] hover:bg-[var(--color-success)]/25"
              : "bg-[var(--color-inset)] text-[var(--color-muted)] hover:bg-[var(--color-surface-2)]",
          )}
        >
          {prefs.enabled ? "Enabled" : "Disabled"}
        </button>
      </header>

      <div className="px-5 pb-3">
        <div
          role="tablist"
          className="relative flex w-full flex-row items-stretch rounded-[12px] bg-[var(--color-inset)] p-1"
        >
          <div
            aria-hidden
            className="pointer-events-none absolute top-1 bottom-1 rounded-[9px] bg-[var(--color-surface)] shadow-[0_1px_2px_rgba(0,0,0,0.12)] transition-[left] duration-200 ease-out"
            style={{
              left: `calc(0.25rem + ${activeIdx} * ((100% - 0.5rem) / 4))`,
              width: "calc((100% - 0.5rem) / 4)",
            }}
          />
          {TABS.map(({ id, label, icon: Icon }) => {
            const active = tab === id;
            return (
              <button
                key={id}
                type="button"
                role="tab"
                aria-selected={active}
                onClick={() => setTab(id)}
                className={cn(
                  "relative z-[1] flex min-w-0 flex-1 flex-row items-center justify-center gap-1.5 rounded-[9px] px-2 py-2 text-[12px] font-medium transition-colors",
                  active
                    ? "text-[var(--color-fg)]"
                    : "text-[var(--color-muted)] hover:text-[var(--color-fg)]",
                )}
              >
                <Icon size={14} weight={active ? "fill" : "regular"} />
                <span>{label}</span>
              </button>
            );
          })}
        </div>
      </div>

      <div className="min-h-0 flex-1 overflow-y-auto border-t border-[var(--color-border)] p-5">
        <AnimatePresence mode="wait" initial={false}>
        {tab === "home" ? (
          <StudioFade key="home" id="dict-home" className="flex flex-col gap-5">
            <div>
              <p className="text-[13px] text-[var(--color-muted)]">{greeting()}</p>
              <p className="mt-1 text-[15px] text-[var(--color-fg)]">
                {prefs.mode === "ptt" ? "Hold" : "Press"}{" "}
                <kbd className="rounded-md border border-[var(--color-border)] bg-[var(--color-inset)] px-1.5 py-0.5 font-mono text-[12px]">
                  {prefs.hotkey.replace("CommandOrControl", "Ctrl")}
                </kbd>{" "}
                {prefs.mode === "ptt"
                  ? "to record — text is typed when you release."
                  : "to start, press again to stop and type."}
              </p>
            </div>

            <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
              {[
                { n: stats.totalWords.toLocaleString(), c: "words dictated" },
                { n: String(stats.sessions), c: "dictations" },
                { n: String(stats.avgWpm), c: "avg words/min" },
                { n: String(stats.streak), c: "day streak" },
              ].map((s) => (
                <div
                  key={s.c}
                  className="rounded-[14px] border border-[var(--color-border)] bg-[var(--color-inset)] px-3.5 py-3"
                >
                  <div className="text-[22px] font-semibold tracking-tight text-[var(--color-fg)]">
                    {s.n}
                  </div>
                  <div className="mt-0.5 text-[11px] text-[var(--color-muted)]">
                    {s.c}
                  </div>
                </div>
              ))}
            </div>

            <div className="rounded-[14px] border border-[var(--color-border)] bg-[var(--color-inset)] p-4">
              <div className="mb-3 flex items-baseline justify-between">
                <h3 className="text-[13px] font-medium text-[var(--color-fg)]">
                  Last 7 days
                </h3>
                <span className="text-[11px] text-[var(--color-faint)]">
                  ~{stats.savedMin} min saved vs typing
                </span>
              </div>
              <WeekChart last7={stats.last7} />
            </div>

            <div>
              <h3 className="mb-2 text-[13px] font-medium text-[var(--color-fg)]">
                Recent
              </h3>
              {history.length === 0 ? (
                <p className="text-[13px] text-[var(--color-muted)]">
                  No dictations yet. Press your hotkey and speak.
                </p>
              ) : (
                <ul className="flex flex-col gap-2">
                  {history.slice(0, 5).map((e) => (
                    <li
                      key={e.id}
                      className="rounded-[12px] border border-[var(--color-border)] bg-[var(--color-surface)] px-3.5 py-2.5"
                    >
                      <p className="line-clamp-2 text-[13px] text-[var(--color-fg)]">
                        {e.text}
                      </p>
                      <p className="mt-1 text-[11px] text-[var(--color-faint)]">
                        {relativeTime(e.ts)} · {e.words} words · {e.status}
                      </p>
                    </li>
                  ))}
                </ul>
              )}
            </div>
          </StudioFade>
        ) : null}

        {tab === "history" ? (
          <StudioFade key="history" id="dict-history" className="flex flex-col gap-4">
            <div className="flex flex-wrap items-center gap-2">
              <div className="relative min-w-[200px] flex-1">
                <MagnifyingGlass
                  size={14}
                  className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-[var(--color-faint)]"
                />
                <input
                  value={query}
                  onChange={(e) => setQuery(e.target.value)}
                  placeholder="Search history…"
                  className="h-9 w-full rounded-[10px] border border-[var(--color-border)] bg-[var(--color-inset)] pl-8 pr-3 text-[13px] outline-none"
                />
              </div>
              <Button
                type="button"
                size="sm"
                variant="secondary"
                onClick={() => exportHistory("txt")}
              >
                <Export size={14} />
                TXT
              </Button>
              <Button
                type="button"
                size="sm"
                variant="secondary"
                onClick={() => exportHistory("csv")}
              >
                <Export size={14} />
                CSV
              </Button>
              <Button
                type="button"
                size="sm"
                variant="ghost"
                onClick={() => {
                  if (confirm("Clear all dictation history?")) {
                    clearHistory();
                    setHistory([]);
                  }
                }}
              >
                <Trash size={14} />
                Clear
              </Button>
            </div>
            {filtered.length === 0 ? (
              <p className="text-[13px] text-[var(--color-muted)]">No entries.</p>
            ) : (
              <ul className="flex flex-col gap-2">
                {filtered.map((e) => (
                  <li
                    key={e.id}
                    className="rounded-[12px] border border-[var(--color-border)] bg-[var(--color-inset)]"
                  >
                    <button
                      type="button"
                      className="w-full px-3.5 py-2.5 text-left"
                      onClick={() =>
                        setExpanded((id) => (id === e.id ? null : e.id))
                      }
                    >
                      <p
                        className={cn(
                          "text-[13px] text-[var(--color-fg)]",
                          expanded !== e.id && "line-clamp-2",
                        )}
                      >
                        {e.text}
                      </p>
                      <p className="mt-1 text-[11px] text-[var(--color-faint)]">
                        {relativeTime(e.ts)} · {e.words} words
                        {e.wpm ? ` · ${e.wpm} wpm` : ""} · {e.status}
                      </p>
                    </button>
                    <div className="flex justify-end gap-1 border-t border-[var(--color-border)] px-2 py-1.5">
                      <Button
                        type="button"
                        size="sm"
                        variant="ghost"
                        onClick={() => {
                          void navigator.clipboard.writeText(e.text);
                        }}
                      >
                        Copy
                      </Button>
                      <Button
                        type="button"
                        size="sm"
                        variant="ghost"
                        onClick={() => {
                          deleteHistoryEntry(e.id);
                          setHistory(readHistory());
                        }}
                      >
                        <Trash size={14} />
                      </Button>
                    </div>
                  </li>
                ))}
              </ul>
            )}
          </StudioFade>
        ) : null}

        {tab === "dictionary" ? (
          <StudioFade key="dictionary" id="dict-dictionary" className="flex flex-col gap-6">
            <div>
              <h3 className="text-[14px] font-medium text-[var(--color-fg)]">
                Boost words
              </h3>
              <p className="mt-1 text-[12px] text-[var(--color-muted)]">
                Names and jargon Whisper should prefer. Sent as an ASR prompt.
              </p>
              <div className="mt-3 flex gap-2">
                <input
                  value={boostInput}
                  onChange={(e) => setBoostInput(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter" && boostInput.trim()) {
                      saveDict(bumpWordScore(boostInput.trim(), 1, dict));
                      setBoostInput("");
                    }
                  }}
                  placeholder="Add a word…"
                  className="h-9 flex-1 rounded-[10px] border border-[var(--color-border)] bg-[var(--color-inset)] px-3 text-[13px] outline-none"
                />
                <Button
                  type="button"
                  size="sm"
                  onClick={() => {
                    if (!boostInput.trim()) return;
                    saveDict(bumpWordScore(boostInput.trim(), 1, dict));
                    setBoostInput("");
                  }}
                >
                  <Plus size={14} />
                  Add
                </Button>
              </div>
              <div className="mt-3 flex flex-wrap gap-1.5">
                {dict.boostWords.map((w) => (
                  <button
                    key={w}
                    type="button"
                    title="Remove"
                    onClick={() =>
                      saveDict({
                        ...dict,
                        boostWords: dict.boostWords.filter((x) => x !== w),
                      })
                    }
                    className="rounded-full border border-[var(--color-border)] bg-[var(--color-surface)] px-2.5 py-1 text-[12px] text-[var(--color-fg)] hover:border-[var(--color-danger)]/40"
                  >
                    {w}
                    {(dict.wordScores?.[w] || 0) > 0 ? (
                      <span className="ml-1 text-[var(--color-faint)]">
                        ·{dict.wordScores?.[w]}
                      </span>
                    ) : null}{" "}
                    ×
                  </button>
                ))}
                {dict.boostWords.length === 0 ? (
                  <span className="text-[12px] text-[var(--color-faint)]">
                    No boost words yet.
                  </span>
                ) : null}
              </div>
            </div>

            <div>
              <h3 className="text-[14px] font-medium text-[var(--color-fg)]">
                Auto-replacements
              </h3>
              <p className="mt-1 text-[12px] text-[var(--color-muted)]">
                Fix common mishears after transcription (e.g. “sonara” → “Sonora”).
              </p>
              <div className="mt-3 grid grid-cols-[1fr_1fr_auto] gap-2">
                <input
                  value={fromInput}
                  onChange={(e) => setFromInput(e.target.value)}
                  placeholder="From"
                  className="h-9 rounded-[10px] border border-[var(--color-border)] bg-[var(--color-inset)] px-3 text-[13px] outline-none"
                />
                <input
                  value={toInput}
                  onChange={(e) => setToInput(e.target.value)}
                  placeholder="To"
                  className="h-9 rounded-[10px] border border-[var(--color-border)] bg-[var(--color-inset)] px-3 text-[13px] outline-none"
                />
                <Button
                  type="button"
                  size="sm"
                  onClick={() => {
                    if (!fromInput.trim()) return;
                    saveDict(
                      learnReplacement(fromInput.trim(), toInput.trim(), dict),
                    );
                    setFromInput("");
                    setToInput("");
                  }}
                >
                  <Plus size={14} />
                </Button>
              </div>
              <ul className="mt-3 flex flex-col gap-1.5">
                {dict.replacements.map((r, i) => (
                  <li
                    key={`${r.from}-${i}`}
                    className="flex items-center justify-between rounded-[10px] border border-[var(--color-border)] bg-[var(--color-inset)] px-3 py-2 text-[13px]"
                  >
                    <span>
                      <span className="text-[var(--color-muted)]">{r.from}</span>
                      <span className="mx-2 text-[var(--color-faint)]">→</span>
                      <span className="text-[var(--color-fg)]">{r.to || "(empty)"}</span>
                    </span>
                    <button
                      type="button"
                      className="text-[var(--color-faint)] hover:text-[var(--color-danger)]"
                      onClick={() =>
                        saveDict({
                          ...dict,
                          replacements: dict.replacements.filter((_, j) => j !== i),
                        })
                      }
                    >
                      <Trash size={14} />
                    </button>
                  </li>
                ))}
              </ul>
            </div>
          </StudioFade>
        ) : null}

        {tab === "settings" ? (
          <StudioFade key="settings" id="dict-settings" className="flex flex-col gap-4">
            <label className="flex items-center justify-between gap-3 rounded-[12px] border border-[var(--color-border)] bg-[var(--color-inset)] px-3.5 py-3">
              <span className="text-[13px] text-[var(--color-fg)]">
                Enable global dictation
              </span>
              <input
                type="checkbox"
                checked={prefs.enabled}
                onChange={(e) => patch({ enabled: e.target.checked })}
              />
            </label>

            <div>
              <span className="mb-1.5 block text-[12px] text-[var(--color-muted)]">
                Hotkey
              </span>
              <HotkeyCapture
                value={prefs.hotkey}
                onChange={(hotkey) => patch({ hotkey })}
                onCapturingChange={(active) => {
                  void dictation.setHotkeyCaptureActive(active);
                }}
              />
            </div>

            <label className="block">
              <span className="mb-1.5 block text-[12px] text-[var(--color-muted)]">
                Mode
              </span>
              <Select
                value={prefs.mode}
                shape="soft"
                onChange={(v) => patch({ mode: v as DictationPrefs["mode"] })}
                options={[
                  {
                    value: "ptt",
                    label: "Hold to record (type on release)",
                  },
                  {
                    value: "toggle",
                    label: "Push to record (type on 2nd press)",
                  },
                ]}
              />
            </label>

            <label className="block">
              <span className="mb-1.5 block text-[12px] text-[var(--color-muted)]">
                Speech model
              </span>
              <Select
                value={prefs.model}
                shape="soft"
                onChange={(v) => patch({ model: v })}
                options={modelOptions}
              />
            </label>

            <label className="block">
              <span className="mb-1.5 block text-[12px] text-[var(--color-muted)]">
                Language
              </span>
              <Select
                value={prefs.language}
                shape="soft"
                onChange={(v) => patch({ language: v })}
                options={langOptions}
              />
              <p className="mt-1.5 text-[11px] text-[var(--color-faint)]">
                Auto-detect scores Whisper language-id, remaps ar/fa↔ur
                confusions, locks the session language, and strips mixed-script
                junk so takes stay clean.
              </p>
            </label>

            {!prefs.language ? (
              <>
                <label className="flex items-center justify-between gap-3 rounded-[12px] border border-[var(--color-border)] bg-[var(--color-inset)] px-3.5 py-3">
                  <span className="text-[13px] text-[var(--color-fg)]">
                    Lock language after first detection
                  </span>
                  <input
                    type="checkbox"
                    checked={prefs.lockDetectedLanguage}
                    onChange={(e) =>
                      patch({ lockDetectedLanguage: e.target.checked })
                    }
                  />
                </label>

                <div className="rounded-[12px] border border-[var(--color-border)] bg-[var(--color-inset)] px-3.5 py-3">
                  <div className="text-[13px] text-[var(--color-fg)]">
                    Auto-detect language hints
                  </div>
                  <p className="mt-1 text-[11px] text-[var(--color-faint)]">
                    Prefer these when Whisper is unsure (empty = all languages).
                  </p>
                  <div className="mt-2.5 flex flex-wrap gap-1.5">
                    {hintOptions.map((h) => {
                      const on = prefs.autoLanguageHints.includes(h.value);
                      return (
                        <button
                          key={h.value}
                          type="button"
                          onClick={() => {
                            const set = new Set(prefs.autoLanguageHints);
                            if (on) set.delete(h.value);
                            else set.add(h.value);
                            patch({
                              autoLanguageHints: [...set],
                            });
                          }}
                          className={cn(
                            "rounded-md border px-2 py-1 text-[11px]",
                            on
                              ? "border-[var(--color-accent)]/50 bg-[var(--color-accent)]/15 text-[var(--color-fg)]"
                              : "border-[var(--color-border)] bg-[var(--color-surface)] text-[var(--color-muted)]",
                          )}
                        >
                          {h.label}
                        </button>
                      );
                    })}
                  </div>
                </div>
              </>
            ) : null}

            <label className="block">
              <span className="mb-1.5 block text-[12px] text-[var(--color-muted)]">
                Text injection
              </span>
              <Select
                value={prefs.injectMethod}
                shape="soft"
                onChange={(v) =>
                  patch({ injectMethod: v as DictationPrefs["injectMethod"] })
                }
                options={[
                  { value: "auto", label: "Auto (UIA → type → paste)" },
                  { value: "uia", label: "UI Automation ValuePattern" },
                  { value: "unicode", label: "Type characters" },
                  { value: "clipboard", label: "Clipboard paste" },
                ]}
              />
            </label>

            <label className="block">
              <span className="mb-1.5 block text-[12px] text-[var(--color-muted)]">
                Silence timeout (seconds)
              </span>
              <input
                type="number"
                min={0.15}
                max={3}
                step={0.05}
                value={prefs.silenceTimeoutSec}
                onChange={(e) =>
                  patch({
                    silenceTimeoutSec: Math.min(
                      3,
                      Math.max(0.15, Number(e.target.value) || 0.25),
                    ),
                  })
                }
                className="w-full rounded-[12px] border border-[var(--color-border)] bg-[var(--color-inset)] px-3.5 py-2.5 text-[13px] text-[var(--color-fg)] outline-none focus:border-[var(--color-accent)]/50"
              />
              <p className="mt-1 text-[11px] text-[var(--color-faint)]">
                Endpointing hangover. Premium default is 0.25s (Silero-style).
              </p>
            </label>

            <label className="block">
              <span className="mb-1.5 block text-[12px] text-[var(--color-muted)]">
                Decode interval (ms)
              </span>
              <input
                type="number"
                min={250}
                max={3000}
                step={50}
                value={prefs.chunkMs}
                onChange={(e) =>
                  patch({
                    chunkMs: Math.min(
                      3000,
                      Math.max(250, Number(e.target.value) || 750),
                    ),
                  })
                }
                className="w-full rounded-[12px] border border-[var(--color-border)] bg-[var(--color-inset)] px-3.5 py-2.5 text-[13px] text-[var(--color-fg)] outline-none focus:border-[var(--color-accent)]/50"
              />
              <p className="mt-1 text-[11px] text-[var(--color-faint)]">
                How often to re-decode while speaking. Streaming uses ~55% of
                this (floor 250ms).
              </p>
            </label>

            <label className="block">
              <span className="mb-1.5 block text-[12px] text-[var(--color-muted)]">
                Ring buffer (seconds)
              </span>
              <input
                type="number"
                min={2}
                max={12}
                step={1}
                value={prefs.ringBufferSec}
                onChange={(e) =>
                  patch({
                    ringBufferSec: Math.min(
                      12,
                      Math.max(2, Number(e.target.value) || 5),
                    ),
                  })
                }
                className="w-full rounded-[12px] border border-[var(--color-border)] bg-[var(--color-inset)] px-3.5 py-2.5 text-[13px] text-[var(--color-fg)] outline-none focus:border-[var(--color-accent)]/50"
              />
            </label>

            {(
              [
                ["requireTextFocus", "Require text field focus"],
                ["removeFillers", "Remove filler words (um, uh)"],
                [
                  "spokenCommands",
                  "Voice commands (new line, undo, select…)",
                ],
                ["autoPunctuation", "Spoken punctuation (when commands off)"],
                ["autoCapitalize", "Auto-capitalize"],
                ["vadEnabled", "Client energy VAD (skip silent GPU work)"],
                ["sileroVad", "Silero VAD on server (trim / gate clips)"],
                ["deepFilterDenoise", "DeepFilterNet denoise (optional install)"],
                ["streamingPartials", "Streaming ASR partials"],
                ["browserAudioProcessing", "Browser AGC / noise suppression"],
                ["contextInjection", "Context from active window title"],
                ["llmCleanup", "LLM cleanup via Ollama (final pass)"],
                ["cleanupOnLowConfidence", "LLM cleanup when confidence is low"],
                ["autoLearn", "Auto-learn dictionary from field edits"],
                ["floatingMic", "Floating mic button"],
                ["startWithWindows", "Start with Windows"],
                ["closeToTray", "Close to tray"],
              ] as const
            ).map(([key, label]) => (
              <label
                key={key}
                className="flex items-center justify-between gap-3 rounded-[12px] border border-[var(--color-border)] bg-[var(--color-inset)] px-3.5 py-3"
              >
                <span className="text-[13px] text-[var(--color-fg)]">{label}</span>
                <input
                  type="checkbox"
                  checked={Boolean(prefs[key])}
                  onChange={(e) => patch({ [key]: e.target.checked })}
                />
              </label>
            ))}

            {prefs.spokenCommands ? (
              <div className="rounded-[12px] border border-[var(--color-border)] bg-[var(--color-inset)] px-3.5 py-3">
                <div className="text-[13px] font-medium text-[var(--color-fg)]">
                  Voice command cheatsheet
                </div>
                <p className="mt-1 text-[12px] text-[var(--color-muted)]">
                  Say these alone or after your sentence. Examples: “hello new
                  line”, “undo”, “select previous paragraph”.
                </p>
                <div className="mt-3 grid gap-3 sm:grid-cols-2">
                  {(
                    Object.entries(voiceCommandsByCategory()) as [
                      VoiceCommandCategory,
                      ReturnType<typeof voiceCommandsByCategory>[VoiceCommandCategory],
                    ][]
                  ).map(([cat, cmds]) => (
                    <div key={cat}>
                      <div className="mb-1 text-[11px] font-semibold uppercase tracking-wide text-[var(--color-faint)]">
                        {VOICE_CAT_LABELS[cat]}
                      </div>
                      <ul className="space-y-1 text-[12px] text-[var(--color-muted)]">
                        {cmds.slice(0, cat === "punctuation" ? 8 : 99).map((c) => (
                          <li key={c.id}>
                            <span className="text-[var(--color-fg)]">
                              {c.phrases[0]}
                            </span>
                            {c.phrases.length > 1 ? (
                              <span className="text-[var(--color-faint)]">
                                {" "}
                                / {c.phrases[1]}
                              </span>
                            ) : null}
                          </li>
                        ))}
                        {cat === "punctuation" && cmds.length > 8 ? (
                          <li className="text-[var(--color-faint)]">
                            + period, comma, quotes, brackets, @ # _ / …
                          </li>
                        ) : null}
                      </ul>
                    </div>
                  ))}
                </div>
              </div>
            ) : null}

            {prefs.cleanupOnLowConfidence || prefs.llmCleanup ? (
              <label className="block">
                <span className="mb-1.5 block text-[12px] text-[var(--color-muted)]">
                  Confidence threshold
                </span>
                <input
                  type="number"
                  min={0.4}
                  max={0.95}
                  step={0.01}
                  value={prefs.confidenceThreshold}
                  onChange={(e) =>
                    patch({
                      confidenceThreshold: Math.min(
                        0.95,
                        Math.max(0.4, Number(e.target.value) || 0.72),
                      ),
                    })
                  }
                  className="w-full rounded-[12px] border border-[var(--color-border)] bg-[var(--color-inset)] px-3.5 py-2.5 text-[13px] text-[var(--color-fg)] outline-none focus:border-[var(--color-accent)]/50"
                />
                <p className="mt-1 text-[11px] text-[var(--color-faint)]">
                  Mean token confidence below this triggers LLM cleanup (default
                  0.72).
                </p>
              </label>
            ) : null}

            {prefs.llmCleanup ? (
              <div className="rounded-[12px] border border-[var(--color-border)] bg-[var(--color-inset)] p-3.5">
                <p className="mb-3 text-[12px] text-[var(--color-muted)]">
                  Final-pass polish via local Ollama (OpenWhispr-style cleanup).
                  Partials stay fast; only sealed utterances are refined.
                </p>
                <label className="mb-3 block">
                  <span className="mb-1.5 block text-[12px] text-[var(--color-muted)]">
                    Ollama URL
                  </span>
                  <input
                    value={prefs.ollamaUrl}
                    onChange={(e) => patch({ ollamaUrl: e.target.value })}
                    className="w-full rounded-[10px] border border-[var(--color-border)] bg-[var(--color-surface)] px-3 py-2 text-[13px] outline-none"
                  />
                </label>
                <label className="mb-3 block">
                  <span className="mb-1.5 block text-[12px] text-[var(--color-muted)]">
                    Model
                  </span>
                  <input
                    value={prefs.ollamaModel}
                    onChange={(e) => patch({ ollamaModel: e.target.value })}
                    placeholder="qwen2.5:3b"
                    className="w-full rounded-[10px] border border-[var(--color-border)] bg-[var(--color-surface)] px-3 py-2 text-[13px] outline-none"
                  />
                </label>
                <Button
                  type="button"
                  size="sm"
                  variant="ghost"
                  onClick={() => {
                    void probeOllama(
                      dictation.getBackendUrl(),
                      prefs.ollamaUrl,
                      prefs.ollamaModel,
                    ).then((r) => {
                      window.alert(r.message);
                    });
                  }}
                >
                  Test Ollama
                </Button>
              </div>
            ) : null}

            <div className="rounded-[12px] border border-[var(--color-border)] bg-[var(--color-inset)] p-3.5">
              <div className="mb-2 flex items-center justify-between gap-2">
                <span className="text-[13px] text-[var(--color-fg)]">
                  Per-app language profiles
                </span>
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  onClick={() =>
                    patch({
                      appLanguageProfiles: [
                        ...prefs.appLanguageProfiles,
                        { exe: "", language: prefs.language || "en" },
                      ].slice(0, 50),
                    })
                  }
                >
                  <Plus className="size-4" />
                  Add
                </Button>
              </div>
              <p className="mb-3 text-[11px] text-[var(--color-muted)]">
                Match by process name (e.g. Code.exe). Overrides the global
                language when that app is focused.
              </p>
              {prefs.appLanguageProfiles.length === 0 ? (
                <p className="text-[12px] text-[var(--color-faint)]">
                  No profiles yet.
                </p>
              ) : (
                <ul className="flex flex-col gap-2">
                  {prefs.appLanguageProfiles.map((p, i) => (
                    <li
                      key={`${p.exe}-${i}`}
                      className="flex flex-wrap items-center gap-2"
                    >
                      <input
                        value={p.exe}
                        placeholder="App.exe"
                        onChange={(e) => {
                          const next = [...prefs.appLanguageProfiles];
                          next[i] = { ...p, exe: e.target.value };
                          patch({ appLanguageProfiles: next });
                        }}
                        className="min-w-[8rem] flex-1 rounded-lg border border-[var(--color-border)] bg-[var(--color-surface)] px-2.5 py-1.5 text-[12px] outline-none"
                      />
                      <Select
                        value={p.language}
                        shape="soft"
                        onChange={(v) => {
                          const next = [...prefs.appLanguageProfiles];
                          next[i] = { ...p, language: v };
                          patch({ appLanguageProfiles: next });
                        }}
                        options={langOptions}
                      />
                      <button
                        type="button"
                        title="Remove profile"
                        className="rounded-lg p-1.5 text-[var(--color-muted)] hover:bg-[var(--color-surface)] hover:text-[var(--color-fg)]"
                        onClick={() =>
                          patch({
                            appLanguageProfiles: prefs.appLanguageProfiles.filter(
                              (_, j) => j !== i,
                            ),
                          })
                        }
                      >
                        <Trash className="size-4" />
                      </button>
                    </li>
                  ))}
                </ul>
              )}
            </div>
          </StudioFade>
        ) : null}
        </AnimatePresence>
      </div>
    </section>
    </StudioFade>
  );
}
