import { formatClock } from "@/lib/audio";
import type { GenerationTake } from "@/lib/takes";
import { cn } from "@/lib/utils";
import { VisPlayButton } from "@/components/VisPlayButton";

interface SessionTakesBoxProps {
  takes: GenerationTake[];
  playingId: string | null;
  onPlayTake: (id: string) => void;
}

/** Session-only generations — standalone panel under the TTS voice sidebar. */
export function SessionTakesBox({
  takes,
  playingId,
  onPlayTake,
}: SessionTakesBoxProps) {
  if (takes.length === 0) return null;

  return (
    <section className="flex max-h-56 shrink-0 flex-col rounded-[var(--radius-xl)] bg-[var(--color-surface)] p-4">
      <div className="mb-3 shrink-0 text-[13px] font-medium text-[var(--color-fg)]">
        Recent generated
      </div>
      <div className="min-h-0 flex-1 space-y-1 overflow-y-auto overscroll-contain pr-0.5">
        {takes.map((t) => {
          const playing = playingId === t.id;
          return (
            <button
              key={t.id}
              type="button"
              onClick={() => onPlayTake(t.id)}
              className={cn(
                "flex w-full items-center gap-2.5 rounded-[12px] px-2 py-2 text-left transition-colors",
                playing
                  ? "bg-[var(--color-accent-soft)]"
                  : "hover:bg-[var(--color-surface-2)]/70",
              )}
            >
              <VisPlayButton
                playing={playing}
                selected={playing}
                onClick={() => onPlayTake(t.id)}
              />
              <span className="min-w-0 flex-1">
                <span className="block truncate text-[12px] font-medium text-[var(--color-fg)]">
                  {t.voiceName}
                </span>
                <span className="mt-0.5 flex items-center gap-1.5 text-[10px] text-[var(--color-faint)]">
                  <span className="shrink-0">{formatClock(t.durationSec)}</span>
                  <span className="opacity-40">·</span>
                  <span className="truncate">{t.text}</span>
                </span>
              </span>
            </button>
          );
        })}
      </div>
    </section>
  );
}
