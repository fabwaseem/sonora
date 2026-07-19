import { useEffect, useMemo, useState } from "react";
import {
  ArrowClockwise,
  Copy,
  DownloadSimple,
  HardDrives,
  Sparkle,
  WarningCircle,
  WifiHigh,
  WifiSlash,
} from "@phosphor-icons/react";
import { Button } from "@/components/ui/button";

const PHASE_COPY: Record<string, string> = {
  start: "Getting started…",
  hostpy: "Installing tools…",
  uv: "Installing tools…",
  python: "Installing Python for Sonora…",
  venv: "Creating your studio workspace…",
  torch: "Installing the AI engine…",
  deps: "Installing packages…",
  kokoro: "Preparing the voice engine…",
  model: "Downloading the voice model…",
  ui: "Almost done…",
  done: "Ready",
};

function formatElapsed(sec: number): string {
  const m = Math.floor(sec / 60);
  const s = sec % 60;
  return m > 0 ? `${m}m ${s.toString().padStart(2, "0")}s` : `${s}s`;
}

function friendlyMessage(phase: string, message: string): string {
  const mapped = PHASE_COPY[phase];
  if (!message.trim()) return mapped ?? "Working…";
  const technical =
    /venv|uv\.|torch|cuda|cu\d{2,3}|GPU detection|pip |site-packages|traceback|\\\\|\/backend\//i.test(
      message,
    );
  if (technical && mapped) return mapped;
  return message;
}

export type SetupIntroMode = "first" | "continue" | "repair";

interface SetupWizardProps {
  running: boolean;
  /** Waiting for the user to start — no install has begun yet. */
  awaitingStart: boolean;
  introMode?: SetupIntroMode;
  percent: number;
  phase: string;
  message: string;
  log: string[];
  error: string | null;
  elapsedSec: number;
  continueSetup?: boolean;
  /** Setup finished but the studio failed to open. */
  launchFailed?: boolean;
  /** Blocked before install because there is no network. */
  offline?: boolean;
  onStart: () => void;
  onRetry: () => void;
  onStartFresh: () => void;
}

const INTRO: Record<
  SetupIntroMode,
  {
    title: string;
    subtitle: string;
    cta: string;
    steps: { icon: typeof HardDrives; label: string; detail: string }[];
  }
> = {
  first: {
    title: "Let’s set up your studio",
    subtitle:
      "Sonora needs a one-time install on this computer. It usually takes a few minutes and needs the internet.",
    cta: "Set up Sonora",
    steps: [
      {
        icon: HardDrives,
        label: "Prepare this computer",
        detail: "Installs Sonora’s tools (no global Python needed).",
      },
      {
        icon: DownloadSimple,
        label: "Download a voice model",
        detail: "About 350 MB — kept on your machine for offline use.",
      },
      {
        icon: Sparkle,
        label: "Open your studio",
        detail: "When it’s done, everything runs privately on this device.",
      },
    ],
  },
  continue: {
    title: "Almost ready",
    subtitle:
      "Most of the setup is already done. One more step downloads the voice model so you can start speaking.",
    cta: "Continue setup",
    steps: [
      {
        icon: DownloadSimple,
        label: "Finish the voice model",
        detail: "A short download — then your studio opens.",
      },
      {
        icon: WifiHigh,
        label: "Stay connected",
        detail: "You’ll need the internet until this step finishes.",
      },
      {
        icon: Sparkle,
        label: "Then you’re offline-ready",
        detail: "After this, Sonora works without the internet.",
      },
    ],
  },
  repair: {
    title: "Let’s start fresh",
    subtitle:
      "A previous setup didn’t finish. We’ll clear the incomplete install and set everything up again. Your downloaded voice models are kept.",
    cta: "Start setup",
    steps: [
      {
        icon: HardDrives,
        label: "Clean up the incomplete install",
        detail: "Removes leftover pieces so setup can run cleanly.",
      },
      {
        icon: DownloadSimple,
        label: "Install what Sonora needs",
        detail: "Same one-time setup as a new computer.",
      },
      {
        icon: Sparkle,
        label: "Open your studio",
        detail: "When it’s done, you’re ready to create.",
      },
    ],
  },
};

export function SetupWizard({
  running,
  awaitingStart,
  introMode = "first",
  percent,
  phase,
  message,
  log,
  error,
  elapsedSec,
  continueSetup = false,
  launchFailed = false,
  offline = false,
  onStart,
  onRetry,
  onStartFresh,
}: SetupWizardProps) {
  const [copied, setCopied] = useState(false);
  const [copyFailed, setCopyFailed] = useState(false);

  const statusText = useMemo(
    () => friendlyMessage(phase, message),
    [phase, message],
  );

  const intro = INTRO[introMode];

  const title = error
    ? offline
      ? "You’re offline"
      : launchFailed
        ? "Couldn’t open your studio"
        : "Setup couldn’t finish"
    : awaitingStart
      ? intro.title
      : continueSetup
        ? "Finishing setup"
        : "Setting up your studio";

  const subtitle = error
    ? offline
      ? "Setup needs the internet to download what Sonora needs. Connect, then try again."
      : launchFailed
        ? "Setup looks complete, but the studio didn’t start. Copy the logs if you need help, then try again."
        : "Something went wrong. You can copy the logs to share, try again, or start fresh."
    : awaitingStart
      ? intro.subtitle
      : continueSetup
        ? "Your environment is ready — downloading the voice model now."
        : "This only happens once. Hang tight while we finish.";

  const copyLogs = async () => {
    const header = [
      "Sonora setup logs",
      `phase=${phase} percent=${percent}`,
      error ? `error=${error}` : null,
      "---",
    ]
      .filter(Boolean)
      .join("\n");
    const text = `${header}\n${log.join("\n")}`.trim();
    if (!text) return;
    try {
      await navigator.clipboard.writeText(text);
      setCopied(true);
      setCopyFailed(false);
      window.setTimeout(() => setCopied(false), 1800);
    } catch {
      try {
        const ta = document.createElement("textarea");
        ta.value = text;
        ta.style.position = "fixed";
        ta.style.left = "-9999px";
        document.body.appendChild(ta);
        ta.select();
        document.execCommand("copy");
        document.body.removeChild(ta);
        setCopied(true);
        setCopyFailed(false);
        window.setTimeout(() => setCopied(false), 1800);
      } catch {
        setCopyFailed(true);
      }
    }
  };

  const displayPercent = running
    ? Math.min(99, Math.max(percent || 1, 1))
    : error
      ? percent
      : percent;

  useEffect(() => {
    setCopied(false);
    setCopyFailed(false);
  }, [error]);

  return (
    <div className="boot-screen relative flex h-full flex-1 flex-col items-center justify-center overflow-hidden px-6">
      <div className="boot-glow" aria-hidden />

      <div className="relative z-10 flex w-full max-w-md flex-col items-center text-center">
        <div className="boot-mark mb-7 flex h-14 w-14 items-center justify-center rounded-[18px] bg-[var(--color-surface-2)] ring-1 ring-[var(--color-border)]">
          {error ? (
            offline ? (
              <WifiSlash
                size={28}
                weight="fill"
                className="text-[var(--color-danger)]"
              />
            ) : (
              <WarningCircle
                size={28}
                weight="fill"
                className="text-[var(--color-danger)]"
              />
            )
          ) : (
            <img
              src="/logo.svg"
              alt=""
              width={56}
              height={56}
              className="h-14 w-14 rounded-[18px]"
              draggable={false}
            />
          )}
        </div>

        <div className="mb-1 text-[11px] font-semibold uppercase tracking-[0.18em] text-[var(--color-faint)]">
          Sonora
        </div>

        <h1 className="text-balance text-[22px] font-semibold tracking-[-0.02em] text-[var(--color-fg)]">
          {title}
        </h1>

        <p className="mt-2 text-pretty text-[13px] leading-relaxed text-[var(--color-muted)]">
          {subtitle}
        </p>

        {awaitingStart && !error ? (
          <div className="mt-8 w-full space-y-5">
            <ul className="space-y-2.5 text-left">
              {intro.steps.map((step) => {
                const Icon = step.icon;
                return (
                  <li
                    key={step.label}
                    className="flex gap-3 rounded-[14px] border border-[var(--color-border)] bg-[var(--color-surface)]/80 px-3.5 py-3"
                  >
                    <span className="mt-0.5 flex h-8 w-8 shrink-0 items-center justify-center rounded-[10px] bg-[var(--color-accent-soft)] text-[var(--color-accent)]">
                      <Icon size={16} weight="bold" />
                    </span>
                    <span className="min-w-0">
                      <span className="block text-[13px] font-medium text-[var(--color-fg)]">
                        {step.label}
                      </span>
                      <span className="mt-0.5 block text-[12px] leading-relaxed text-[var(--color-muted)]">
                        {step.detail}
                      </span>
                    </span>
                  </li>
                );
              })}
            </ul>

            <Button size="lg" className="w-full" onClick={onStart}>
              {intro.cta}
            </Button>

            <p className="text-[11px] text-[var(--color-faint)]">
              Needs a network connection · only once on this computer
            </p>
          </div>
        ) : !error ? (
          <>
            <div
              className="boot-wave mt-8 flex h-8 items-end justify-center gap-1.5"
              aria-hidden
            >
              {Array.from({ length: 5 }, (_, i) => (
                <span
                  key={i}
                  className="boot-bar"
                  style={{ animationDelay: `${i * 0.12}s` }}
                />
              ))}
            </div>

            <div className="mt-8 w-full">
              <div className="mb-2 flex items-center justify-between gap-3 text-left">
                <p className="min-w-0 flex-1 truncate text-[13px] text-[var(--color-fg)]">
                  {statusText}
                </p>
                <span className="shrink-0 font-mono text-[12px] tabular-nums text-[var(--color-accent)]">
                  {displayPercent}%
                </span>
              </div>
              <div className="h-1.5 overflow-hidden rounded-full bg-[var(--color-surface-2)] ring-1 ring-[var(--color-border)]">
                <div
                  className="h-full rounded-full bg-[linear-gradient(90deg,var(--color-accent),var(--color-accent-2))] transition-[width] duration-500 ease-out"
                  style={{
                    width: `${Math.min(100, Math.max(0, displayPercent))}%`,
                  }}
                />
              </div>
              <p className="mt-2 text-[11px] text-[var(--color-faint)]">
                {running
                  ? `${formatElapsed(elapsedSec)} elapsed · keep this window open`
                  : "Needs a network connection · one-time setup"}
              </p>
            </div>
          </>
        ) : (
          <div className="mt-8 w-full space-y-4">
            <div className="rounded-[12px] border border-[var(--color-danger)]/30 bg-[var(--color-danger)]/10 px-3.5 py-3 text-left text-[12px] leading-relaxed text-[var(--color-danger)] select-text">
              {error}
            </div>

            <div className="flex flex-col gap-2 sm:flex-row sm:justify-center">
              {!offline && !launchFailed ? (
                <Button
                  variant="secondary"
                  size="lg"
                  icon={Copy}
                  disabled={log.length === 0}
                  onClick={() => void copyLogs()}
                >
                  {copied ? "Copied" : copyFailed ? "Copy failed" : "Copy logs"}
                </Button>
              ) : null}
              <Button
                size="lg"
                icon={ArrowClockwise}
                onClick={onRetry}
                disabled={running}
              >
                {launchFailed ? "Open studio" : "Try again"}
              </Button>
              {!launchFailed && !offline ? (
                <Button
                  variant="ghost"
                  size="lg"
                  onClick={onStartFresh}
                  disabled={running}
                >
                  Start fresh
                </Button>
              ) : null}
            </div>

            {offline ? (
              <p className="text-[11px] text-[var(--color-faint)]">
                Check Wi‑Fi or Ethernet, then tap Try again.
              </p>
            ) : !launchFailed ? (
              <p className="text-[11px] text-[var(--color-faint)]">
                “Start fresh” clears the incomplete install and begins again.
                Downloaded voice models are kept.
              </p>
            ) : null}
          </div>
        )}

        <p className="mt-10 text-[11px] text-[var(--color-faint)]">
          by <span className="text-[var(--color-muted)]">@fabwaseem</span>
        </p>
      </div>
    </div>
  );
}
