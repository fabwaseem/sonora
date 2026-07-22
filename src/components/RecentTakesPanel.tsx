import { DownloadSimple, Trash } from "@phosphor-icons/react";
import { VisPlayButton } from "@/components/VisPlayButton";
import { StudioStagger, StudioStaggerItem } from "@/components/ui/studio-fade";
import { cn } from "@/lib/utils";
import { formatClock } from "@/lib/audio";
import type { GenerationTake } from "@/lib/takes";

interface RecentTakesPanelProps {
  takes: GenerationTake[];
  selectedId: string | null;
  playingId: string | null;
  onPlayTake: (id: string) => void;
  onDownload: (id: string) => void;
  onDelete: (id: string) => void;
  onGoGenerate: () => void;
}

export function RecentTakesPanel({
  takes,
  selectedId,
  playingId,
  onPlayTake,
  onDownload,
  onDelete,
  onGoGenerate,
}: RecentTakesPanelProps) {
  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="mb-3 flex items-baseline justify-between gap-2">
        <div className="text-[13px] font-medium text-[var(--color-fg)]">
          Recents
        </div>
        <p className="text-[11px] text-[var(--color-faint)]">
          {takes.length === 0 ? "Nothing yet" : `${takes.length} saved`}
        </p>
      </div>

      <StudioStagger className="min-h-0 flex-1 space-y-1.5 overflow-auto pr-0.5">
        {takes.length === 0 ? (
          <div className="rounded-[14px] border border-dashed border-[var(--color-border)] px-3 py-6 text-center">
            <p className="text-[12px] text-[var(--color-faint)]">
              Nothing generated yet.
            </p>
            <button
              type="button"
              className="mt-3 text-[12px] font-medium text-[var(--color-accent)] hover:underline"
              onClick={onGoGenerate}
            >
              Create a take
            </button>
          </div>
        ) : (
          takes.map((t) => {
            const on = t.id === selectedId;
            const playing = playingId === t.id;
            const preview = t.text.trim() || "Untitled take";
            return (
              <StudioStaggerItem key={t.id}>
                <div
                  role="button"
                  tabIndex={0}
                  aria-label={`Play take by ${t.voiceName}`}
                  aria-pressed={playing}
                  onClick={() => onPlayTake(t.id)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter" || e.key === " ") {
                      e.preventDefault();
                      onPlayTake(t.id);
                    }
                  }}
                  className={cn(
                    "group relative cursor-pointer overflow-hidden rounded-[14px] border px-2.5 py-2.5 transition-colors",
                    on
                      ? "border-[var(--color-accent)]/45 bg-[var(--color-accent-soft)]"
                      : "border-transparent hover:bg-[var(--color-surface-2)]/70",
                  )}
                >
                  <div className="flex items-start gap-3">
                    <VisPlayButton
                      playing={playing}
                      selected={on}
                      onClick={() => onPlayTake(t.id)}
                    />
                    <div className="min-w-0 flex-1 overflow-hidden pr-1 text-left">
                      <div className="flex min-w-0 items-center gap-1.5 text-[10px] text-[var(--color-faint)]">
                        <span className="shrink-0">
                          {formatClock(t.durationSec)}
                        </span>
                        <span className="shrink-0 opacity-40">·</span>
                        <span className="truncate">{t.voiceName}</span>
                      </div>
                      <p
                        className={cn(
                          "take-preview mt-0.5 min-w-0 text-[12px] leading-snug",
                          on
                            ? "text-[var(--color-fg)]"
                            : "text-[var(--color-muted)]",
                        )}
                      >
                        {preview}
                      </p>
                      <div className="mt-1 text-[10px] text-[var(--color-faint)]">
                        {new Date(t.createdAt).toLocaleString([], {
                          month: "short",
                          day: "numeric",
                          hour: "numeric",
                          minute: "2-digit",
                        })}
                      </div>
                    </div>
                  </div>

                  <div
                    className={cn(
                      "pointer-events-none absolute inset-y-0 right-0 flex items-center",
                      "opacity-0 transition-opacity duration-150",
                      "group-hover:pointer-events-auto group-hover:opacity-100",
                      "group-focus-within:pointer-events-auto group-focus-within:opacity-100",
                    )}
                  >
                    <div
                      className="pointer-events-none absolute inset-0 w-full"
                      style={{
                        background:
                          "linear-gradient(to left, #0a0a0a 0%, #0a0a0acc 48%, transparent 100%)",
                      }}
                      aria-hidden
                    />
                    <div className="relative z-10 flex items-center gap-1 py-2 pl-8 pr-2">
                      <button
                        type="button"
                        title="Save"
                        aria-label="Save"
                        className="inline-flex h-7 w-7 items-center justify-center rounded-full border border-[var(--color-border)] bg-[var(--color-surface-2)] text-[var(--color-muted)] transition-colors hover:border-[var(--color-border-strong)] hover:text-[var(--color-fg)]"
                        onClick={(e) => {
                          e.preventDefault();
                          e.stopPropagation();
                          onDownload(t.id);
                        }}
                        onPointerDown={(e) => e.stopPropagation()}
                      >
                        <DownloadSimple size={13} weight="bold" />
                      </button>
                      <button
                        type="button"
                        title="Delete"
                        aria-label="Delete"
                        className="inline-flex h-7 w-7 items-center justify-center rounded-full border border-[var(--color-border)] bg-[var(--color-surface-2)] text-[var(--color-muted)] transition-colors hover:border-[var(--color-danger)]/50 hover:text-[var(--color-danger)]"
                        onClick={(e) => {
                          e.preventDefault();
                          e.stopPropagation();
                          onDelete(t.id);
                        }}
                        onPointerDown={(e) => e.stopPropagation()}
                      >
                        <Trash size={13} weight="bold" />
                      </button>
                    </div>
                  </div>
                </div>
              </StudioStaggerItem>
            );
          })
        )}
      </StudioStagger>
    </div>
  );
}
