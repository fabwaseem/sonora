import { useEffect, useState } from "react";
import { CircleNotch, DownloadSimple, X } from "@phosphor-icons/react";
import {
  installUpdateAndRelaunch,
  probeForUpdate,
  type UpdateOffer,
  type UpdateProgress,
} from "@/lib/updater";
import { formatBytes, formatSpeed } from "@/lib/backend";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";

function formatPercent(percent: number | null): string | null {
  if (percent == null) return null;
  return Number.isInteger(percent) ? `${percent}%` : `${percent.toFixed(1)}%`;
}

/** Launch check + frosted banner when an update is ready. */
export function UpdateChecker() {
  const [offer, setOffer] = useState<UpdateOffer | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [dismissed, setDismissed] = useState(false);
  const [progress, setProgress] = useState<UpdateProgress | null>(null);

  useEffect(() => {
    const timer = window.setTimeout(() => {
      void (async () => {
        try {
          const next = await probeForUpdate();
          if (next) setOffer(next);
        } catch {
          /* quiet on launch */
        }
      })();
    }, 1500);
    return () => window.clearTimeout(timer);
  }, []);

  if (!offer || dismissed) return null;

  async function install() {
    if (!offer) return;
    setBusy(true);
    setError(null);
    setProgress({
      phase: "downloading",
      downloaded: 0,
      total: null,
      percent: null,
      speed: null,
    });
    try {
      await installUpdateAndRelaunch(offer.update, setProgress);
    } catch (e) {
      setBusy(false);
      setProgress(null);
      setError(e instanceof Error ? e.message : String(e));
    }
  }

  const percentLabel = formatPercent(progress?.percent ?? null);
  const isWindowsInstall = /windows/i.test(navigator.userAgent);
  const phaseLabel =
    progress?.phase === "installing"
      ? isWindowsInstall
        ? "Opening installer…"
        : "Installing…"
      : progress?.phase === "done"
        ? isWindowsInstall
          ? "Installer should open…"
          : "Restarting…"
        : percentLabel
          ? `Downloading ${percentLabel}`
          : progress
            ? "Downloading…"
            : "Update now";

  const detailLine = (() => {
    if (!progress) return null;
    if (progress.phase === "installing" || progress.phase === "done") {
      return isWindowsInstall
        ? "A setup window should appear — finish it to update."
        : "Applying update…";
    }
    const parts: string[] = [];
    if (progress.total) {
      parts.push(
        `${formatBytes(progress.downloaded)} / ${formatBytes(progress.total)}`,
      );
    } else if (progress.downloaded > 0) {
      parts.push(formatBytes(progress.downloaded));
    } else {
      parts.push("Starting download…");
    }
    if (percentLabel) parts.push(percentLabel);
    const speed = formatSpeed(progress.speed);
    if (speed && speed !== "—") parts.push(speed);
    return parts.join(" · ");
  })();

  return (
    <div className="pointer-events-none fixed inset-x-0 top-14 z-[200] flex justify-center px-3">
      <div className="panel pointer-events-auto mt-2 w-full max-w-xl p-3.5 shadow-[0_18px_48px_rgba(0,0,0,0.55)]">
        <div className="flex items-start gap-3">
          <div className="min-w-0 flex-1">
            <p className="text-[13px] font-semibold tracking-tight text-[var(--color-fg)]">
              Update {offer.version} ready
            </p>
            <p className="mt-0.5 line-clamp-2 text-[11px] text-[var(--color-muted)]">
              {offer.notes}
            </p>
            {error ? (
              <p className="mt-1.5 text-[11px] text-[var(--color-danger)]">
                {error}
              </p>
            ) : null}
          </div>
          <div className="flex shrink-0 items-center gap-1.5">
            <Button size="sm" disabled={busy} onClick={() => void install()}>
              {busy ? (
                <CircleNotch size={14} className="animate-spin" weight="bold" />
              ) : (
                <DownloadSimple size={14} weight="bold" />
              )}
              {phaseLabel}
            </Button>
            <Button
              size="icon-sm"
              variant="ghost"
              disabled={busy}
              title="Later"
              onClick={() => setDismissed(true)}
              icon={X}
            />
          </div>
        </div>

        {progress ? (
          <div className="mt-2.5 space-y-1.5">
            <div className="h-1.5 overflow-hidden rounded-full bg-white/8">
              <div
                className={cn(
                  "h-full rounded-full bg-[var(--color-accent)]",
                  progress.percent == null &&
                    progress.phase === "downloading" &&
                    "w-1/3 animate-pulse",
                )}
                style={
                  progress.percent != null
                    ? {
                        width: `${progress.percent}%`,
                        transition: "width 1s linear",
                      }
                    : progress.phase === "installing" ||
                        progress.phase === "done"
                      ? { width: "100%", transition: "width 0.3s ease-out" }
                      : undefined
                }
              />
            </div>
            {detailLine ? (
              <p className="text-[10px] tabular-nums text-[var(--color-faint)]">
                {detailLine}
              </p>
            ) : null}
          </div>
        ) : null}
      </div>
    </div>
  );
}
