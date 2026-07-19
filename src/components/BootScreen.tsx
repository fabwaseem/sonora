import { Waveform } from "@phosphor-icons/react";

export type BootTone = "checking" | "starting" | "connecting";

const COPY: Record<
  BootTone,
  { title: string; subtitle: string }
> = {
  checking: {
    title: "Getting things ready",
    subtitle: "Making sure Voice Studio is set up on this computer.",
  },
  starting: {
    title: "Opening your studio",
    subtitle: "Warming up the voices — just a few seconds.",
  },
  connecting: {
    title: "Almost there",
    subtitle: "Connecting to your private studio on this device.",
  },
};

interface BootScreenProps {
  tone?: BootTone;
}

export function BootScreen({ tone = "starting" }: BootScreenProps) {
  const { title, subtitle } = COPY[tone];

  return (
    <div className="boot-screen relative flex h-full flex-1 flex-col items-center justify-center overflow-hidden px-6">
      <div className="boot-glow" aria-hidden />

      <div className="relative z-10 flex max-w-sm flex-col items-center text-center">
        <div className="boot-mark mb-7 flex h-14 w-14 items-center justify-center rounded-[18px] bg-[var(--color-surface-2)] ring-1 ring-[var(--color-border)]">
          <Waveform
            size={26}
            weight="bold"
            className="text-[var(--color-accent)]"
          />
        </div>

        <div className="mb-1 text-[11px] font-semibold uppercase tracking-[0.18em] text-[var(--color-faint)]">
          Voice Studio
        </div>

        <h1 className="text-balance text-[22px] font-semibold tracking-[-0.02em] text-[var(--color-fg)]">
          {title}
        </h1>

        <p className="mt-2 text-pretty text-[13px] leading-relaxed text-[var(--color-muted)]">
          {subtitle}
        </p>

        <div className="boot-wave mt-8 flex h-8 items-end justify-center gap-1.5" aria-hidden>
          {Array.from({ length: 5 }, (_, i) => (
            <span key={i} className="boot-bar" style={{ animationDelay: `${i * 0.12}s` }} />
          ))}
        </div>

        <div className="mt-6 flex items-center gap-1.5" aria-hidden>
          <span className="boot-dot" />
          <span className="boot-dot" style={{ animationDelay: "0.2s" }} />
          <span className="boot-dot" style={{ animationDelay: "0.4s" }} />
        </div>

        <p className="mt-10 text-[11px] text-[var(--color-faint)]">
          by{" "}
          <span className="text-[var(--color-muted)]">@fabwaseem</span>
        </p>
      </div>
    </div>
  );
}
