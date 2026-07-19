import { useEffect, useRef, type ReactNode, type RefObject } from "react";
import {
  BookOpen,
  CaretDown,
  Clock,
  SpeakerHigh,
  Stop,
  TextT,
} from "@phosphor-icons/react";
import { cn } from "@/lib/utils";

type SampleScript = { id: string; label: string; text: string };

interface GenerateDockProps {
  chars: number;
  words: number;
  estSec: number;
  busy: boolean;
  genElapsedSec: number;
  canGenerate: boolean;
  sampleScripts: SampleScript[];
  matchedSample: SampleScript | null;
  sampleOpen: boolean;
  onSampleOpenChange: (open: boolean) => void;
  onApplySample: (script: SampleScript) => void;
  onGenerate: () => void;
  onCancel: () => void;
  /** Last successful run summary, e.g. "12.8s · 22059 ms". */
  meta?: string | null;
}

function formatGenEta(sec: number): string {
  if (sec <= 0) return "—";
  if (sec >= 60) {
    return `~${Math.floor(sec / 60)}m ${Math.round(sec % 60)}s`;
  }
  return `~${sec < 10 ? sec.toFixed(1) : Math.round(sec)}s`;
}

export function GenerateDock({
  chars,
  words,
  estSec,
  busy,
  genElapsedSec,
  canGenerate,
  sampleScripts,
  matchedSample,
  sampleOpen,
  onSampleOpenChange,
  onApplySample,
  onGenerate,
  onCancel,
  meta = null,
}: GenerateDockProps) {
  const sampleMenuRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!sampleOpen) return;
    const onDoc = (e: MouseEvent) => {
      if (!sampleMenuRef.current?.contains(e.target as Node)) {
        onSampleOpenChange(false);
      }
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onSampleOpenChange(false);
    };
    document.addEventListener("mousedown", onDoc);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onDoc);
      document.removeEventListener("keydown", onKey);
    };
  }, [sampleOpen, onSampleOpenChange]);

  useEffect(() => {
    if (!busy) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        onCancel();
      }
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [busy, onCancel]);

  const estLabel = formatGenEta(estSec);
  const progressPct =
    busy && estSec > 0
      ? Math.min(92, (genElapsedSec / estSec) * 100)
      : busy
        ? 28
        : 0;

  return (
    <div className="gen-dock shrink-0">
      <div className="flex flex-wrap items-center gap-2">
        <StatChip
          icon={<TextT size={12} weight="bold" />}
          value={chars.toLocaleString()}
          label="chars"
        />
        <StatChip value={words.toLocaleString()} label="words" />
        <StatChip
          icon={<Clock size={12} weight="bold" />}
          value={estLabel}
          label="gen"
          accent
        />

        <div className="ml-auto min-w-0 max-w-full">
          {busy ? (
            <div className="flex items-center gap-2 text-[11px] text-[var(--color-muted)]">
              <span className="gen-pulse-dot" />
              <span className="font-mono tabular-nums">
                Generating… {genElapsedSec}s
              </span>
            </div>
          ) : meta ? (
            <p
              className="truncate text-right font-mono text-[11px] tabular-nums text-[var(--color-faint)]"
              title={meta}
            >
              {meta}
            </p>
          ) : (
            <p className="truncate text-right text-[11px] text-[var(--color-faint)]">
              Ready to synthesize
            </p>
          )}
        </div>
      </div>

      {busy ? (
        <div
          className="gen-dock-progress"
          role="progressbar"
          aria-valuemin={0}
          aria-valuemax={100}
          aria-valuenow={Math.round(progressPct)}
          aria-label="Generation progress"
        >
          <div
            className="gen-dock-progress-fill"
            style={{ width: `${progressPct}%` }}
          />
        </div>
      ) : (
        <div className="h-px bg-[var(--color-border)]/80" />
      )}

      <div className="flex items-center gap-3">
        <SamplePicker
          sampleMenuRef={sampleMenuRef}
          sampleScripts={sampleScripts}
          matchedSample={matchedSample}
          sampleOpen={sampleOpen}
          disabled={busy}
          onSampleOpenChange={onSampleOpenChange}
          onApplySample={onApplySample}
        />

        {busy ? (
          <button
            type="button"
            className={cn(
              "gen-dock-cancel inline-flex h-11 shrink-0 items-center justify-center gap-2 rounded-full px-6 text-[13px] font-semibold transition-[transform,opacity,box-shadow] duration-200 ease-out",
              "hover:scale-[1.02] active:scale-[0.98]",
            )}
            onClick={onCancel}
            title="Cancel generation (Esc)"
          >
            <Stop size={18} weight="fill" />
            Cancel
          </button>
        ) : (
          <button
            type="button"
            className={cn(
              "gen-dock-cta inline-flex h-11 shrink-0 items-center justify-center gap-2 rounded-full px-6 text-[13px] font-semibold transition-[transform,opacity,box-shadow] duration-200 ease-out",
              "disabled:pointer-events-none disabled:opacity-40",
              "hover:scale-[1.02] active:scale-[0.98]",
            )}
            disabled={!canGenerate}
            onClick={onGenerate}
          >
            <SpeakerHigh size={18} weight="fill" />
            Generate
          </button>
        )}
      </div>
    </div>
  );
}

function StatChip({
  value,
  label,
  icon,
  accent = false,
}: {
  value: string;
  label: string;
  icon?: ReactNode;
  accent?: boolean;
}) {
  return (
    <span
      className={cn(
        "inline-flex items-center gap-1.5 rounded-full px-2.5 py-1",
        accent
          ? "bg-[var(--color-accent-soft)] text-[var(--color-accent-2)]"
          : "bg-[var(--color-inset)] text-[var(--color-muted)]",
      )}
    >
      {icon ? (
        <span className={accent ? "text-[var(--color-accent)]" : "opacity-70"}>
          {icon}
        </span>
      ) : null}
      <span className="font-mono text-[11px] tabular-nums tracking-tight">
        {value}
      </span>
      <span
        className={cn(
          "text-[10px] font-medium uppercase tracking-wide",
          accent ? "text-[var(--color-accent)]/80" : "text-[var(--color-faint)]",
        )}
      >
        {label}
      </span>
    </span>
  );
}

function SamplePicker({
  sampleMenuRef,
  sampleScripts,
  matchedSample,
  sampleOpen,
  disabled = false,
  onSampleOpenChange,
  onApplySample,
}: {
  sampleMenuRef: RefObject<HTMLDivElement | null>;
  sampleScripts: SampleScript[];
  matchedSample: SampleScript | null;
  sampleOpen: boolean;
  disabled?: boolean;
  onSampleOpenChange: (open: boolean) => void;
  onApplySample: (script: SampleScript) => void;
}) {
  return (
    <div className="relative min-w-0 flex-1" ref={sampleMenuRef}>
      <button
        type="button"
        disabled={disabled}
        className={cn(
          "inline-flex h-11 max-w-full items-center gap-2.5 rounded-full border px-3.5 text-[12.5px] transition-colors duration-150",
          "disabled:pointer-events-none disabled:opacity-40",
          sampleOpen
            ? "border-[var(--color-accent)]/40 bg-[var(--color-accent-soft)] text-[var(--color-fg)]"
            : "border-[var(--color-border-strong)] bg-[var(--color-surface)] text-[var(--color-muted)] hover:border-[var(--color-fg)]/20 hover:text-[var(--color-fg)]",
        )}
        aria-haspopup="menu"
        aria-expanded={sampleOpen}
        onClick={() => {
          if (disabled) return;
          onSampleOpenChange(!sampleOpen);
        }}
      >
        <span className="inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-[var(--color-inset)] text-[var(--color-muted)]">
          <BookOpen size={13} weight="bold" />
        </span>
        <span className="min-w-0 truncate font-medium">
          {matchedSample?.label ?? "Sample script"}
        </span>
        <CaretDown
          size={12}
          className={cn(
            "ml-auto shrink-0 opacity-70 transition-transform duration-200",
            sampleOpen && "rotate-180",
          )}
        />
      </button>
      {sampleOpen && !disabled ? (
        <div
          role="menu"
          className="absolute bottom-full left-0 z-20 mb-2 max-h-64 w-[min(100%,320px)] overflow-auto rounded-[14px] border border-[var(--color-border)] bg-[var(--color-surface-2)] py-1.5 shadow-[var(--shadow-frost)]"
        >
          {sampleScripts.map((s) => {
            const on = matchedSample?.id === s.id;
            return (
              <button
                key={s.id}
                type="button"
                role="menuitem"
                className={cn(
                  "flex w-full flex-col items-start gap-0.5 px-3.5 py-2.5 text-left transition-colors hover:bg-white/5",
                  on && "bg-[var(--color-accent-soft)]",
                )}
                onClick={() => onApplySample(s)}
              >
                <span
                  className={cn(
                    "text-[12px] font-medium",
                    on
                      ? "text-[var(--color-accent)]"
                      : "text-[var(--color-fg)]",
                  )}
                >
                  {s.label}
                </span>
                <span className="line-clamp-2 text-[10px] leading-snug text-[var(--color-faint)]">
                  {s.text}
                </span>
              </button>
            );
          })}
        </div>
      ) : null}
    </div>
  );
}
