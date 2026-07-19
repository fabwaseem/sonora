import { useEffect, useRef, useState } from "react";
import {
  ArrowSquareOut,
  CheckCircle,
  CircleNotch,
  DownloadSimple,
  Trash,
  WarningCircle,
  X,
} from "@phosphor-icons/react";
import { Button } from "@/components/ui/button";
import { MODEL_SIZE_LABEL } from "@/lib/backend";
import type { EngineJob } from "@/hooks/useEngineJobs";
import { cn } from "@/lib/utils";

export type EngineJobKind =
  | "install"
  | "download"
  | "uninstall"
  | "delete-weights";

const TITLES: Record<EngineJobKind, string> = {
  install: "Install engine",
  download: "Download weights",
  uninstall: "Uninstall engine",
  "delete-weights": "Delete weights",
};

const CONFIRM_COPY: Record<
  EngineJobKind,
  (name: string, size: string) => string
> = {
  install: (name) =>
    `Install the isolated Python environment for ${name} (packages + torch — not the model weights). This can take several minutes. You can hide this and keep using the app.`,
  download: (name, size) =>
    `Download model weights for ${name}${size ? ` (${size})` : ""} into the shared cache. Separate from the Python env install. You can hide this and keep generating with your current engine.`,
  uninstall: (name) =>
    `Remove the isolated environment for ${name}. Model weights are kept unless you also delete them.`,
  "delete-weights": (name) =>
    `Delete downloaded weights for ${name} from disk. You can download them again later.`,
};

interface EngineJobDialogProps {
  kind: EngineJobKind;
  engineName: string;
  displayName: string;
  /** Live job from the background runner (null while confirming). */
  job: EngineJob | null;
  /** When true, skip confirm and begin immediately (chained install→download). */
  autoStart?: boolean;
  onStart: () => Promise<void>;
  /** Hide without canceling — job keeps running. */
  onHide: () => void;
  /** Cancel an in-flight download (weights only). */
  onCancel?: () => Promise<void>;
  onDismiss: () => void;
}

export function EngineJobDialog({
  kind,
  engineName,
  displayName,
  job,
  autoStart = false,
  onStart,
  onHide,
  onCancel,
  onDismiss,
}: EngineJobDialogProps) {
  const needsConfirm =
    !autoStart &&
    (kind === "download" || kind === "uninstall" || kind === "delete-weights");
  const [confirming, setConfirming] = useState(
    needsConfirm && (!job || job.phase !== "running"),
  );
  const [starting, setStarting] = useState(false);
  const [cancelling, setCancelling] = useState(false);
  const logRef = useRef<HTMLDivElement>(null);
  const size = MODEL_SIZE_LABEL[engineName] ?? "";

  useEffect(() => {
    if (job?.phase === "running") setConfirming(false);
  }, [job?.phase]);

  // Install / auto-chained download: kick off when the sheet opens, unless a
  // job is already attached (we may have started download before opening).
  useEffect(() => {
    if (job?.phase === "running" || job?.phase === "done" || job?.phase === "error") {
      return;
    }
    if (!needsConfirm && !job && !starting) {
      void begin();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    if (logRef.current) logRef.current.scrollTop = logRef.current.scrollHeight;
  }, [job?.log]);

  const busy = job?.phase === "running" || starting || (autoStart && !job);
  const destructive = kind === "uninstall" || kind === "delete-weights";
  const phase = job?.phase;
  const showError = phase === "error";
  const showDone = phase === "done";
  const showBusy = busy && !showError;

  const begin = async () => {
    setStarting(true);
    setConfirming(false);
    try {
      await onStart();
    } finally {
      setStarting(false);
    }
  };

  const requestCancel = async () => {
    if (!onCancel || cancelling) return;
    setCancelling(true);
    try {
      await onCancel();
    } finally {
      setCancelling(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-[60] flex items-center justify-center p-4"
      role="dialog"
      aria-modal="true"
    >
      <div
        className="absolute inset-0 bg-black/65 backdrop-blur-[2px]"
        onClick={onHide}
      />
      <div className="panel relative flex max-h-[min(720px,90vh)] w-full max-w-lg flex-col overflow-hidden p-0">
        <div className="flex items-start justify-between gap-3 border-b border-[var(--color-border)] px-5 py-4">
          <div>
            <div className="text-[11px] uppercase tracking-[0.14em] text-[var(--color-faint)]">
              {TITLES[kind]}
            </div>
            <h2 className="mt-1 font-[family-name:var(--font-display)] text-[18px] font-semibold text-[var(--color-fg)]">
              {displayName}
            </h2>
          </div>
          <Button
            variant="ghost"
            size="icon-sm"
            icon={X}
            onClick={onHide}
            title="Hide — job keeps running"
          />
        </div>

        <div className="flex min-h-0 flex-1 flex-col gap-3 overflow-hidden p-5">
          {confirming && !job ? (
            <p className="text-[13px] leading-relaxed text-[var(--color-muted)]">
              {CONFIRM_COPY[kind](displayName, size)}
            </p>
          ) : (
            <>
              <div className="flex items-center gap-2 text-[13px] text-[var(--color-fg)]">
                {showBusy ? (
                  <CircleNotch
                    size={16}
                    className="animate-spin text-[var(--color-accent)]"
                  />
                ) : showDone ? (
                  <CheckCircle
                    size={16}
                    className="text-[var(--color-success)]"
                    weight="fill"
                  />
                ) : showError ? (
                  <WarningCircle
                    size={16}
                    className="text-[var(--color-danger)]"
                    weight="fill"
                  />
                ) : (
                  <CircleNotch
                    size={16}
                    className="animate-spin text-[var(--color-accent)]"
                  />
                )}
                <span>
                  {job?.message ||
                    (showBusy
                      ? kind === "download"
                        ? "Starting download…"
                        : "Starting…"
                      : "…")}
                </span>
              </div>

              {kind === "download" && job?.percent != null ? (
                <div className="inset h-2 overflow-hidden p-0">
                  <div
                    className="h-full rounded-[inherit] bg-[linear-gradient(90deg,var(--color-accent),var(--color-accent-2))] transition-[width] duration-300"
                    style={{
                      width: `${Math.min(100, Math.max(0, job.percent))}%`,
                    }}
                  />
                </div>
              ) : null}

              {job?.meta ? (
                <div className="font-mono text-[11px] text-[var(--color-muted)]">
                  {job.meta}
                </div>
              ) : null}

              {busy ? (
                <p className="text-[11px] leading-relaxed text-[var(--color-faint)]">
                  {kind === "download"
                    ? "This runs in the background. Hide to keep generating, or Cancel to stop the download."
                    : "This runs in the background. Hide to keep generating with your current engine — progress stays on the Engines button."}
                </p>
              ) : null}

              {job?.error ? (
                <div className="rounded-[10px] border border-[var(--color-danger)]/35 bg-[var(--color-danger)]/10 px-3 py-2 text-[12px] text-[var(--color-danger)] select-text">
                  {job.error}
                </div>
              ) : null}

              <div
                ref={logRef}
                className="inset min-h-[140px] flex-1 overflow-auto p-3 font-mono text-[11px] leading-relaxed text-[var(--color-muted)] select-text"
                style={{ userSelect: "text" }}
              >
                {!job?.log?.length ? (
                  <span className="text-[var(--color-faint)]">
                    {showBusy
                      ? "Waiting for progress…"
                      : showError
                        ? "No log captured — see the error above."
                        : "Log output…"}
                  </span>
                ) : (
                  <pre className="m-0 whitespace-pre-wrap break-all">
                    {job.log.join("\n")}
                  </pre>
                )}
              </div>
            </>
          )}
        </div>

        <div className="flex items-center justify-end gap-2 border-t border-[var(--color-border)] px-5 py-3">
          {confirming && !job ? (
            <>
              <Button variant="secondary" onClick={onHide}>
                Cancel
              </Button>
              <Button
                variant={destructive ? "danger" : "default"}
                icon={destructive ? Trash : DownloadSimple}
                onClick={() => void begin()}
              >
                {kind === "download"
                  ? "Download"
                  : kind === "uninstall"
                    ? "Uninstall"
                    : "Delete"}
              </Button>
            </>
          ) : (
            <>
              {phase === "error" ? (
                <Button
                  variant="secondary"
                  onClick={() => void begin()}
                  icon={CircleNotch}
                >
                  Retry
                </Button>
              ) : null}
              {phase === "done" || phase === "error" ? (
                <Button variant="secondary" onClick={onDismiss}>
                  Dismiss
                </Button>
              ) : (
                <>
                  {kind === "download" && onCancel ? (
                    <Button
                      variant="secondary"
                      disabled={cancelling}
                      onClick={() => void requestCancel()}
                    >
                      {cancelling ? "Cancelling…" : "Cancel download"}
                    </Button>
                  ) : null}
                  <Button
                    variant="default"
                    icon={ArrowSquareOut}
                    onClick={onHide}
                  >
                    Hide & continue
                  </Button>
                </>
              )}
            </>
          )}
        </div>
      </div>
    </div>
  );
}

export function EngineStatusDots({
  installed,
  downloaded,
  loaded,
  active,
  weightsMode = "required",
}: {
  installed: boolean;
  downloaded: boolean;
  loaded: boolean;
  active: boolean;
  /** required = must Download; lazy = pulls on first use (e.g. Chatterbox). */
  weightsMode?: "required" | "lazy" | "ready";
}) {
  const weightsLabel =
    downloaded || weightsMode === "ready"
      ? "weights"
      : weightsMode === "lazy"
        ? "on first use"
        : "no weights";
  const weightsOk = downloaded || weightsMode === "lazy" || weightsMode === "ready";

  return (
    <div className="flex flex-wrap items-center gap-x-1.5 gap-y-0.5 text-[10px] text-[var(--color-faint)]">
      <span
        className={cn(
          installed ? "text-[var(--color-success)]" : "text-[var(--color-faint)]",
        )}
        title={
          installed
            ? "Python environment is installed"
            : "Needs Install (isolated packages)"
        }
      >
        {installed ? "env" : "no env"}
      </span>
      <span>·</span>
      <span
        className={cn(
          weightsOk ? "text-[var(--color-success)]" : "text-[var(--color-faint)]",
        )}
        title={
          downloaded
            ? "Model weights are on disk"
            : weightsMode === "lazy"
              ? "Weights download automatically the first time you generate"
              : "Needs Download (model weights)"
        }
      >
        {weightsLabel}
      </span>
      {active ? (
        <>
          <span>·</span>
          <span className="text-[var(--color-accent)]">
            {loaded ? "loaded" : "lazy"}
          </span>
        </>
      ) : null}
    </div>
  );
}

/** Compact progress strip for an engine card. */
export function EngineJobBadge({
  job,
  onOpen,
}: {
  job: EngineJob;
  onOpen?: () => void;
}) {
  const pct =
    job.percent != null ? Math.round(Math.min(100, Math.max(0, job.percent))) : null;
  const label =
    job.phase === "done"
      ? job.kind === "download"
        ? "Downloaded"
        : job.kind === "install"
          ? "Installed"
          : job.kind === "uninstall"
            ? "Uninstalled"
            : "Deleted"
      : job.phase === "error"
        ? job.kind === "download"
          ? "Download failed"
          : job.kind === "install"
            ? "Install failed"
            : job.kind === "uninstall"
              ? "Uninstall failed"
              : "Delete failed"
        : job.kind === "download"
          ? "Downloading"
          : job.kind === "install"
            ? "Installing"
            : job.kind === "uninstall"
              ? "Uninstalling"
              : "Deleting";

  return (
    <button
      type="button"
      onClick={onOpen}
      className={cn(
        "mt-2 w-full rounded-[8px] border px-2 py-1.5 text-left transition-colors",
        job.phase === "running" &&
          "border-[var(--color-accent)]/35 bg-[var(--color-accent-soft)]",
        job.phase === "done" &&
          "border-[var(--color-success)]/35 bg-[var(--color-success)]/10",
        job.phase === "error" &&
          "border-[var(--color-danger)]/35 bg-[var(--color-danger)]/10",
      )}
    >
      <div className="flex items-center justify-between gap-2 text-[10px]">
        <span className="flex items-center gap-1.5 text-[var(--color-fg)]">
          {job.phase === "running" ? (
            <CircleNotch size={11} className="animate-spin text-[var(--color-accent)]" />
          ) : job.phase === "done" ? (
            <CheckCircle size={11} className="text-[var(--color-success)]" weight="fill" />
          ) : (
            <WarningCircle size={11} className="text-[var(--color-danger)]" weight="fill" />
          )}
          {label}
          {job.phase === "running" && pct != null ? ` ${pct}%` : ""}
        </span>
        <span className="font-mono text-[var(--color-faint)]">details</span>
      </div>
      {job.phase === "running" && pct != null ? (
        <div className="mt-1.5 h-1 overflow-hidden rounded-full bg-black/25">
          <div
            className="h-full rounded-full bg-[var(--color-accent)] transition-[width] duration-300"
            style={{ width: `${pct}%` }}
          />
        </div>
      ) : null}
      {job.phase === "error" && job.error ? (
        <div className="mt-1 truncate text-[10px] text-[var(--color-danger)]">
          {job.error}
        </div>
      ) : null}
    </button>
  );
}
