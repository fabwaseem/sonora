import { useEffect, useMemo, useState } from "react";
import {
  ArrowClockwise,
  Copy,
  WarningCircle,
  WifiSlash,
} from "@phosphor-icons/react";
import { Button } from "@/components/ui/button";

const PHASE_COPY: Record<string, string> = {
  start: "Getting started…",
  hostpy: "Checking your computer…",
  uv: "Installing helper tools…",
  python: "Installing Python…",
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
  // Prefer our friendly phase label when the backend message is technical.
  const technical =
    /venv|uv\.|torch|cuda|cu\d{2,3}|GPU detection|pip |site-packages|traceback|\\\\|\/backend\//i.test(
      message,
    );
  if (technical && mapped) return mapped;
  return message;
}

interface SetupWizardProps {
  running: boolean;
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
  onRetry: () => void;
  onStartFresh: () => void;
}

export function SetupWizard({
  running,
  percent,
  phase,
  message,
  log,
  error,
  elapsedSec,
  continueSetup = false,
  launchFailed = false,
  offline = false,
  onRetry,
  onStartFresh,
}: SetupWizardProps) {
  const [copied, setCopied] = useState(false);
  const [copyFailed, setCopyFailed] = useState(false);

  const statusText = useMemo(
    () => friendlyMessage(phase, message),
    [phase, message],
  );

  const title = error
    ? offline
      ? "You’re offline"
      : launchFailed
        ? "Couldn’t open your studio"
        : "Setup couldn’t finish"
    : continueSetup
      ? "Finishing setup"
      : "Setting up your studio";

  const subtitle = error
    ? offline
      ? "Setup needs the internet to download Python packages and the voice model. Connect, then try again."
      : launchFailed
        ? "Setup looks complete, but the studio didn’t start. Copy the logs if you need help, then try again."
        : "Something went wrong. You can copy the logs to share, try again, or start fresh."
    : continueSetup
      ? "Your environment is ready — downloading the voice model now."
      : "This only happens once. We’ll install everything Sonora needs on this computer.";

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

  // Keep progress bar from looking frozen at 0 while bootstrapping.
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

        {!error ? (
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
                  ? `${formatElapsed(elapsedSec)} elapsed · needs a network connection`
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
