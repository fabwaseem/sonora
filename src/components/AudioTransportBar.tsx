import { useId, useState } from "react";
import {
  DownloadSimple,
  Pause,
  Play,
  Queue,
  Repeat,
  RepeatOnce,
  SkipBack,
  SkipForward,
  SpeakerHigh,
  SpeakerLow,
  SpeakerX,
  X,
} from "@phosphor-icons/react";
import { formatClock } from "@/lib/audio";
import { repeatModeLabel, type RepeatMode } from "@/lib/playbackPrefs";
import { cn } from "@/lib/utils";

export interface AudioTransportBarProps {
  playing: boolean;
  currentTime: number;
  duration: number;
  volume: number;
  muted: boolean;
  canPrev: boolean;
  canNext: boolean;
  repeatMode: RepeatMode;
  autoplayNext: boolean;
  /** Optional now-playing label (full player only). */
  title?: string | null;
  subtitle?: string | null;
  /** Tighter padding for the global dock. */
  compact?: boolean;
  className?: string;
  onTogglePlay: () => void;
  onSeek: (time: number) => void;
  onPrev: () => void;
  onNext: () => void;
  onCycleRepeat: () => void;
  onToggleAutoplay: () => void;
  onVolume: (value: number) => void;
  onToggleMute: () => void;
  onSave: () => void;
  /** When set, shows a close control (global dock). */
  onClose?: () => void;
}

/** Shared transport — Player screen + global mini bar. */
export function AudioTransportBar({
  playing,
  currentTime,
  duration,
  volume,
  muted,
  canPrev,
  canNext,
  repeatMode,
  autoplayNext,
  title,
  subtitle,
  compact = false,
  className,
  onTogglePlay,
  onSeek,
  onPrev,
  onNext,
  onCycleRepeat,
  onToggleAutoplay,
  onVolume,
  onToggleMute,
  onSave,
  onClose,
}: AudioTransportBarProps) {
  const scrubId = useId();
  const volId = useId();
  const [dragging, setDragging] = useState(false);
  const [draft, setDraft] = useState(0);
  const [volOpen, setVolOpen] = useState(false);
  const [volDragging, setVolDragging] = useState(false);
  const shown = dragging ? draft : currentTime;
  const pct = duration > 0 ? Math.min(100, (shown / duration) * 100) : 0;
  const volPct = (muted ? 0 : volume) * 100;
  const volumeExpanded = volOpen || volDragging;
  const VolumeIcon =
    muted || volume === 0
      ? SpeakerX
      : volume < 0.45
        ? SpeakerLow
        : SpeakerHigh;
  const repeatActive = repeatMode !== "off";
  const RepeatIcon = repeatMode === "one" ? RepeatOnce : Repeat;
  const repeatTitle = repeatModeLabel(repeatMode);
  const showNowPlaying = Boolean(title) && !compact;

  return (
    <div
      className={cn(
        "relative z-20 shrink-0 rounded-[16px] border border-[var(--color-border)] bg-[var(--color-surface-2)]",
        compact ? "px-3 py-2" : "px-3 pb-2.5 pt-3",
        className,
      )}
    >
      {showNowPlaying ? (
        <div className="mb-2.5 min-w-0 px-0.5">
          <div className="truncate text-[13px] font-semibold tracking-tight text-[var(--color-fg)]">
            {title}
          </div>
          {subtitle ? (
            <p className="mt-0.5 truncate text-[11px] text-[var(--color-faint)]">
              {subtitle}
            </p>
          ) : null}
        </div>
      ) : null}

      <div
        className={cn(
          "group/progress flex items-center gap-2.5",
          compact ? "mb-1.5" : "mb-2.5",
          dragging && "is-scrubbing",
        )}
      >
        <span className="w-9 shrink-0 text-right font-mono text-[11px] tabular-nums text-[var(--color-faint)]">
          {formatClock(shown)}
        </span>

        <div className="relative flex h-4 min-w-0 flex-1 items-center">
          <div
            className={cn(
              "pointer-events-none relative w-full overflow-hidden rounded-full bg-[var(--color-border)] transition-[height] duration-150 ease-out",
              dragging ? "h-1" : "h-[3px] group-hover/progress:h-1",
            )}
          >
            <div
              className="absolute inset-y-0 left-0 rounded-full bg-[var(--color-accent)]"
              style={{ width: `${pct}%` }}
            />
          </div>
          <label htmlFor={scrubId} className="sr-only">
            Scrub playback
          </label>
          <input
            id={scrubId}
            type="range"
            min={0}
            max={Math.max(duration, 0.01)}
            step={0.01}
            value={shown}
            className="player-progress-input"
            style={{ ["--scrub-pct" as string]: `${pct}%` }}
            onPointerDown={() => {
              setDragging(true);
              setDraft(currentTime);
            }}
            onPointerUp={(e) => {
              const v = Number((e.target as HTMLInputElement).value);
              setDragging(false);
              onSeek(v);
            }}
            onChange={(e) => {
              const v = Number(e.target.value);
              setDraft(v);
              if (!dragging) onSeek(v);
            }}
          />
        </div>

        <span className="w-9 shrink-0 font-mono text-[11px] tabular-nums text-[var(--color-faint)]">
          {formatClock(duration)}
        </span>
      </div>

      <div className="grid grid-cols-[minmax(0,1fr)_auto_minmax(0,1fr)] items-center gap-2">
        <div className="relative z-0 flex min-w-0 justify-start overflow-hidden">
          <div
            className={cn(
              "flex h-9 items-center overflow-hidden rounded-full transition-[width,padding,background-color] duration-200 ease-out",
              volumeExpanded
                ? "w-[128px] bg-[var(--color-inset)] pl-0.5 pr-2.5"
                : "w-9 bg-transparent px-0",
            )}
            onMouseEnter={() => setVolOpen(true)}
            onMouseLeave={() => {
              if (!volDragging) setVolOpen(false);
            }}
            onFocusCapture={() => setVolOpen(true)}
            onBlurCapture={(e) => {
              if (
                !e.currentTarget.contains(e.relatedTarget as Node) &&
                !volDragging
              ) {
                setVolOpen(false);
              }
            }}
          >
            <button
              type="button"
              className="inline-flex h-9 w-9 shrink-0 items-center justify-center text-[var(--color-muted)] transition-colors hover:text-[var(--color-fg)]"
              onClick={onToggleMute}
              aria-label={muted ? "Unmute" : "Mute"}
              title={muted ? "Unmute" : "Mute"}
            >
              <VolumeIcon size={18} weight="bold" />
            </button>
            <label htmlFor={volId} className="sr-only">
              Volume
            </label>
            <input
              id={volId}
              type="range"
              min={0}
              max={1}
              step={0.01}
              value={muted ? 0 : volume}
              tabIndex={volumeExpanded ? 0 : -1}
              className={cn(
                "audio-scrub volume-scrub min-w-0 transition-[opacity,width,margin] duration-200 ease-out",
                volumeExpanded
                  ? "ml-0.5 w-[84px] opacity-100"
                  : "pointer-events-none ml-0 w-0 opacity-0",
              )}
              style={{ ["--scrub-pct" as string]: `${volPct}%` }}
              onPointerDown={() => setVolDragging(true)}
              onPointerUp={() => {
                setVolDragging(false);
                setVolOpen(true);
              }}
              onChange={(e) => onVolume(Number(e.target.value))}
              aria-valuetext={`${Math.round(volPct)}%`}
            />
          </div>
        </div>

        <div className="relative z-10 flex items-center gap-1">
          <button
            type="button"
            className={cn(
              "inline-flex h-9 w-9 items-center justify-center rounded-full transition-colors",
              repeatActive
                ? "bg-[var(--color-accent-soft)] text-[var(--color-accent)]"
                : "text-[var(--color-muted)] hover:bg-[var(--color-inset)] hover:text-[var(--color-fg)]",
            )}
            onClick={(e) => {
              e.preventDefault();
              e.stopPropagation();
              onCycleRepeat();
            }}
            aria-label={repeatTitle}
            title={repeatTitle}
          >
            <RepeatIcon size={18} weight={repeatActive ? "bold" : "regular"} />
          </button>

          <button
            type="button"
            className="inline-flex h-9 w-9 items-center justify-center text-[var(--color-muted)] transition-colors hover:text-[var(--color-fg)] disabled:opacity-30"
            onClick={onPrev}
            disabled={!canPrev}
            aria-label="Previous take"
          >
            <SkipBack size={20} weight="fill" />
          </button>

          <button
            type="button"
            className="inline-flex h-11 w-11 items-center justify-center rounded-full bg-[var(--color-accent)] text-white shadow-[0_0_0_4px_color-mix(in_srgb,var(--color-accent)_22%,transparent)] transition-transform hover:scale-[1.04] active:scale-[0.98]"
            onClick={onTogglePlay}
            aria-label={playing ? "Pause" : "Play"}
          >
            {playing ? (
              <Pause size={20} weight="fill" />
            ) : (
              <Play size={20} weight="fill" className="ml-0.5" />
            )}
          </button>

          <button
            type="button"
            className="inline-flex h-9 w-9 items-center justify-center text-[var(--color-muted)] transition-colors hover:text-[var(--color-fg)] disabled:opacity-30"
            onClick={onNext}
            disabled={!canNext}
            aria-label="Next take"
          >
            <SkipForward size={20} weight="fill" />
          </button>

          <button
            type="button"
            className={cn(
              "inline-flex h-9 w-9 items-center justify-center rounded-full transition-colors",
              autoplayNext
                ? "bg-[var(--color-accent-soft)] text-[var(--color-accent)]"
                : "text-[var(--color-muted)] hover:bg-[var(--color-inset)] hover:text-[var(--color-fg)]",
            )}
            onClick={(e) => {
              e.preventDefault();
              e.stopPropagation();
              onToggleAutoplay();
            }}
            aria-label={
              autoplayNext ? "Autoplay next on" : "Autoplay next off"
            }
            title={
              autoplayNext ? "Autoplay next: on" : "Autoplay next: off"
            }
            aria-pressed={autoplayNext}
          >
            <Queue size={18} weight={autoplayNext ? "bold" : "regular"} />
          </button>
        </div>

        <div className="relative z-0 flex min-w-0 items-center justify-end gap-0.5 overflow-hidden">
          <button
            type="button"
            className="group/save inline-flex h-9 max-w-[9rem] items-center overflow-hidden rounded-full text-[var(--color-muted)] transition-[background-color,padding,color] duration-200 ease-out hover:bg-[var(--color-inset)] hover:px-2.5 hover:text-[var(--color-fg)] focus-visible:bg-[var(--color-inset)] focus-visible:px-2.5 focus-visible:text-[var(--color-fg)]"
            onClick={onSave}
            aria-label="Save"
            title="Save"
          >
            <span className="inline-flex h-9 w-9 shrink-0 items-center justify-center">
              <DownloadSimple size={18} weight="bold" />
            </span>
            <span className="max-w-0 overflow-hidden whitespace-nowrap text-[12px] font-medium opacity-0 transition-[max-width,opacity,margin] duration-200 ease-out group-hover/save:mr-2.5 group-hover/save:max-w-[3rem] group-hover/save:opacity-100 group-focus-visible/save:mr-2.5 group-focus-visible/save:max-w-[3rem] group-focus-visible/save:opacity-100">
              Save
            </span>
          </button>
          {onClose ? (
            <button
              type="button"
              className="inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-full text-[var(--color-muted)] transition-colors hover:bg-[var(--color-inset)] hover:text-[var(--color-fg)]"
              onClick={onClose}
              aria-label="Close player"
              title="Close"
            >
              <X size={18} weight="bold" />
            </button>
          ) : null}
        </div>
      </div>
    </div>
  );
}
