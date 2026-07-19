import { ClosedCaptioning, SpeakerHigh } from "@phosphor-icons/react";
import { AudioTransportBar } from "@/components/AudioTransportBar";
import { AudioVisualizer } from "@/components/AudioVisualizer";
import { IdleBlobs } from "@/components/IdleBlobs";
import { Button } from "@/components/ui/button";
import type { WavPlayer } from "@/lib/audio";
import type { RepeatMode } from "@/lib/playbackPrefs";
import type { GenerationTake } from "@/lib/takes";
import { cn } from "@/lib/utils";

interface PlayerScreenProps {
  take: GenerationTake | null;
  hasTakes: boolean;
  canPrev: boolean;
  canNext: boolean;
  player: WavPlayer;
  playback: {
    playing: boolean;
    currentTime: number;
    duration: number;
    volume: number;
    muted: boolean;
  };
  repeatMode: RepeatMode;
  autoplayNext: boolean;
  onTogglePlay: () => void;
  onSeek: (time: number) => void;
  onPrev: () => void;
  onNext: () => void;
  onCycleRepeat: () => void;
  onToggleAutoplay: () => void;
  onVolume: (value: number) => void;
  onToggleMute: () => void;
  onSave: () => void;
  onGoGenerate: () => void;
  onTranscribe?: () => void;
}

export function PlayerScreen({
  take,
  hasTakes,
  canPrev,
  canNext,
  player,
  playback,
  repeatMode,
  autoplayNext,
  onTogglePlay,
  onSeek,
  onPrev,
  onNext,
  onCycleRepeat,
  onToggleAutoplay,
  onVolume,
  onToggleMute,
  onSave,
  onGoGenerate,
  onTranscribe,
}: PlayerScreenProps) {
  if (!hasTakes) {
    return (
      <div className="flex h-full flex-col items-center justify-center px-6 text-center">
        <div className="mb-4 flex h-14 w-14 items-center justify-center rounded-[18px] bg-[var(--color-surface-2)] ring-1 ring-[var(--color-border)]">
          <SpeakerHigh size={26} className="text-[var(--color-faint)]" />
        </div>
        <h2 className="text-[18px] font-semibold tracking-tight text-[var(--color-fg)]">
          No recordings yet
        </h2>
        <p className="mt-2 max-w-sm text-[13px] leading-relaxed text-[var(--color-muted)]">
          Generate a voice from your script, then open it here to listen with
          the full player.
        </p>
        <button
          type="button"
          className="mt-5 inline-flex h-10 items-center rounded-full bg-white px-4 text-[13px] font-semibold text-[#0a0a0a]"
          onClick={onGoGenerate}
        >
          Go to Text to speech
        </button>
      </div>
    );
  }

  if (!take) {
    return (
      <div className="flex h-full flex-col items-center justify-center px-6 text-center text-[13px] text-[var(--color-faint)]">
        Loading take…
      </div>
    );
  }

  const duration =
    playback.duration > 0 ? playback.duration : take.durationSec;

  return (
    <div className="relative flex h-full min-h-0 flex-col overflow-hidden">
      <div className="relative min-h-0 flex-1 overflow-hidden rounded-[20px] bg-[var(--color-inset)] ring-1 ring-[var(--color-border)]">
        <div
          className="pointer-events-none absolute inset-0"
          style={{
            background:
              "radial-gradient(ellipse at 50% 78%, color-mix(in srgb, var(--color-accent) 18%, transparent), transparent 68%)",
          }}
        />

        <IdleBlobs
          className={cn(
            "z-[1] transition-opacity duration-500",
            playback.playing ? "opacity-0" : "opacity-100",
          )}
        />

        <AudioVisualizer
          player={player}
          active={playback.playing}
          className={cn(
            "pointer-events-none absolute inset-0 z-[2] transition-opacity duration-500",
            playback.playing ? "opacity-95" : "opacity-0",
          )}
        />

        <div className="absolute inset-x-0 top-0 z-10 flex items-start justify-between gap-3 p-5">
          <div className="min-w-0">
            <div className="text-[11px] font-medium uppercase tracking-[0.16em] text-[var(--color-faint)]">
              Now playing
            </div>
            <div className="mt-1.5 truncate text-[22px] font-semibold tracking-tight text-[var(--color-fg)]">
              {take.voiceName}
            </div>
            <p className="mt-1.5 line-clamp-2 max-w-2xl text-[13px] leading-relaxed text-[var(--color-muted)]">
              {take.text}
            </p>
          </div>
          {onTranscribe ? (
            <Button
              variant="secondary"
              size="sm"
              className="shrink-0"
              icon={ClosedCaptioning}
              onClick={onTranscribe}
            >
              Transcribe
            </Button>
          ) : null}
        </div>
      </div>

      <AudioTransportBar
        className="mt-3"
        playing={playback.playing}
        currentTime={playback.currentTime}
        duration={duration}
        volume={playback.volume}
        muted={playback.muted}
        canPrev={canPrev}
        canNext={canNext}
        repeatMode={repeatMode}
        autoplayNext={autoplayNext}
        onTogglePlay={onTogglePlay}
        onSeek={onSeek}
        onPrev={onPrev}
        onNext={onNext}
        onCycleRepeat={onCycleRepeat}
        onToggleAutoplay={onToggleAutoplay}
        onVolume={onVolume}
        onToggleMute={onToggleMute}
        onSave={onSave}
      />
    </div>
  );
}
