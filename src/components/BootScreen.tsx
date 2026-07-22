import { AnimatePresence, motion, useReducedMotion } from "motion/react";
import { STUDIO_EASE, studioTransition } from "@/lib/studioMotion";
import { cn } from "@/lib/utils";

export type BootTone = "checking" | "starting" | "connecting";

const COPY: Record<
  BootTone,
  { kicker: string; title: string; subtitle: string }
> = {
  checking: {
    kicker: "Setup",
    title: "Getting things ready",
    subtitle: "Making sure Sonora is set up on this computer.",
  },
  starting: {
    kicker: "Studio",
    title: "Opening your studio",
    subtitle: "Warming up the voices — just a few seconds.",
  },
  connecting: {
    kicker: "Local",
    title: "Almost there",
    subtitle: "Connecting to your private studio on this device.",
  },
};

const WAVE = [0.35, 0.55, 0.8, 1, 0.72, 0.95, 0.6, 0.88, 0.48, 0.7, 0.42];

interface BootScreenProps {
  tone?: BootTone;
  className?: string;
}

export function BootScreen({ tone = "starting", className }: BootScreenProps) {
  const reduce = useReducedMotion() ?? false;
  const { kicker, title, subtitle } = COPY[tone];

  return (
    <div
      className={cn(
        "boot-screen relative flex h-full min-h-0 flex-col items-center justify-center overflow-hidden px-6",
        className,
      )}
    >
      <div className="boot-atmosphere" aria-hidden>
        <div className="boot-orb boot-orb-a" />
        <div className="boot-orb boot-orb-b" />
        <div className="boot-grid" />
        <div className="boot-noise" />
      </div>

      <motion.div
        className="relative z-10 flex w-full max-w-[22rem] flex-col items-center text-center"
        initial={reduce ? false : { opacity: 0, y: 12 }}
        animate={{ opacity: 1, y: 0 }}
        transition={{ duration: 0.45, ease: STUDIO_EASE }}
      >
        <div className="boot-mark-wrap mb-8">
          <span className="boot-mark-ring" aria-hidden />
          <img
            src="/logo.svg"
            alt=""
            width={64}
            height={64}
            className="boot-mark relative z-[1] h-16 w-16 rounded-[20px]"
            draggable={false}
          />
        </div>

        <AnimatePresence mode="wait" initial={false}>
          <motion.div
            key={tone}
            className="flex flex-col items-center"
            initial={reduce ? false : { opacity: 0, y: 8 }}
            animate={{ opacity: 1, y: 0 }}
            exit={reduce ? undefined : { opacity: 0, y: -6 }}
            transition={studioTransition}
          >
            <p className="boot-kicker">{kicker}</p>
            <h1 className="mt-2 text-balance text-[24px] font-semibold tracking-[-0.025em] text-[var(--color-fg)]">
              {title}
            </h1>
            <p className="mt-2.5 max-w-[34ch] text-pretty text-[13px] leading-relaxed text-[var(--color-muted)]">
              {subtitle}
            </p>
          </motion.div>
        </AnimatePresence>

        <div className="boot-wave mt-10 flex h-10 items-end justify-center gap-[5px]" aria-hidden>
          {WAVE.map((amp, i) => (
            <span
              key={i}
              className="boot-bar"
              style={{
                animationDelay: `${i * 0.07}s`,
                height: `${Math.round(amp * 100)}%`,
              }}
            />
          ))}
        </div>

        <div className="boot-progress mt-8" aria-hidden>
          <span className="boot-progress-shine" />
        </div>
      </motion.div>
    </div>
  );
}
