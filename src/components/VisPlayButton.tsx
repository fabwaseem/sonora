import { cn } from "@/lib/utils";

interface VisPlayButtonProps {
  playing: boolean;
  selected?: boolean;
  onClick: () => void;
  label?: string;
}

/** Circular waveform control — tap to play/pause; bars animate while playing. */
export function VisPlayButton({
  playing,
  selected = false,
  onClick,
  label = "Play",
}: VisPlayButtonProps) {
  return (
    <button
      type="button"
      title={playing ? "Pause" : label}
      aria-label={playing ? "Pause" : label}
      onClick={(e) => {
        e.stopPropagation();
        onClick();
      }}
      className={cn(
        "mt-0.5 flex h-9 w-9 shrink-0 items-center justify-center rounded-full transition-transform hover:scale-105",
        selected || playing
          ? "bg-[var(--color-accent)] text-white"
          : "bg-[var(--color-inset)] text-[var(--color-muted)] hover:text-[var(--color-fg)]",
      )}
    >
      <span className={cn("vis-mini", playing && "is-playing")} aria-hidden>
        <span className="vis-mini-bar" />
        <span className="vis-mini-bar" />
        <span className="vis-mini-bar" />
        <span className="vis-mini-bar" />
        <span className="vis-mini-bar" />
      </span>
    </button>
  );
}
