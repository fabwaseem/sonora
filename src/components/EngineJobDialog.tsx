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
import { ModalShell } from "@/components/ui/modal-shell";
import { MODEL_SIZE_LABEL } from "@/lib/backend";
import type { EngineJob } from "@/hooks/useEngineJobs";
import { cn } from "@/lib/utils";

export type EngineJobKind =
  | "install"
  | "download"
  | "uninstall"
  | "delete-weights";

const TITLES: Record<EngineJobKind, string> = {
  install: "Download",
  download: "Download",
  uninstall: "Delete",
  "delete-weights": "Delete",
};

const CONFIRM_COPY: Record<
  EngineJobKind,
  (name: string, size: string) => string
> = {
  install: (name, size) =>
    `Download ${name}${size ? ` (${size})` : ""}? This may take a few minutes.`,
  download: (name, size) =>
    `Download ${name}${size ? ` (${size})` : ""}?`,
  uninstall: (name) =>
    `Delete ${name} from this computer?`,
  "delete-weights": (name) =>
    `Delete ${name} from this computer? You can download it again later.`,
};

interface EngineJobDialogProps {
  kind: EngineJobKind;
  engineName: string;
  displayName: string;
  /** Live job from the background runner (null while confirming). */
  job: EngineJob | null;
  /** When true, skip confirm and begin immediately (chained install→download). */
  autoStart?: boolean;
  onStart: (opts?: { forceFresh?: boolean }) => Promise<void>;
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
    (kind === "install" ||
      kind === "download" ||
      kind === "uninstall" ||
      kind === "delete-weights");
  const [confirming, setConfirming] = useState(
    needsConfirm && (!job || job.phase !== "running"),
  );
  const [starting, setStarting] = useState(false);
  const [cancelling, setCancelling] = useState(false);
  const [sheetOpen, setSheetOpen] = useState(true);
  const logRef = useRef<HTMLDivElement>(null);
  const size = MODEL_SIZE_LABEL[engineName] ?? "";

  const hide = () => {
    setSheetOpen(false);
    window.setTimeout(() => onHide(), 200);
  };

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
  const queued = job?.phase === "queued";
  const destructive = kind === "uninstall" || kind === "delete-weights";
  const phase = job?.phase;
  const showError = phase === "error";
  const showDone = phase === "done";
  const showBusy = busy && !showError && !queued;

  const begin = async (opts?: { forceFresh?: boolean }) => {
    setStarting(true);
    setConfirming(false);
    try {
      await onStart(opts);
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
    <ModalShell open={sheetOpen} onClose={hide} zClass="z-[60]">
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
            onClick={hide}
            title="Close"
          />
        </div>

        <div className="flex min-h-0 flex-1 flex-col gap-3 overflow-hidden p-5">
          {confirming && !job ? (
            <p className="text-[13px] leading-relaxed text-[var(--color-muted)]">
              {CONFIRM_COPY[kind](displayName, size)}
            </p>
          ) : queued ? (
            <p className="text-[13px] leading-relaxed text-[var(--color-muted)]">
              {job?.message ?? "Queued"} — starts after the current download
              finishes.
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
                      ? "Waiting…"
                      : showError
                        ? "No log."
                        : "Log…"}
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
              <Button variant="secondary" onClick={hide}>
                Cancel
              </Button>
              <Button
                variant={destructive ? "danger" : "default"}
                icon={destructive ? Trash : DownloadSimple}
                onClick={() => void begin()}
              >
                {kind === "download" || kind === "install"
                  ? "Download"
                  : "Delete"}
              </Button>
            </>
          ) : queued ? (
            <Button variant="default" onClick={hide}>
              Close
            </Button>
          ) : (
            <>
              {phase === "error" ? (
                <Button
                  variant="secondary"
                  onClick={() =>
                    void begin(
                      kind === "download" || kind === "install"
                        ? { forceFresh: true }
                        : undefined,
                    )
                  }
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
                      {cancelling ? "Cancelling…" : "Cancel"}
                    </Button>
                  ) : null}
                  <Button
                    variant="default"
                    icon={ArrowSquareOut}
                    onClick={hide}
                  >
                    Close
                  </Button>
                </>
              )}
            </>
          )}
        </div>
      </div>
    </ModalShell>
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
      ? "Downloaded"
      : weightsMode === "lazy"
        ? "Auto"
        : "Not downloaded";
  const weightsOk = downloaded || weightsMode === "lazy" || weightsMode === "ready";

  return (
    <div className="flex flex-wrap items-center gap-x-1.5 gap-y-0.5 text-[10px] text-[var(--color-faint)]">
      <span
        className={cn(
          installed ? "text-[var(--color-success)]" : "text-[var(--color-faint)]",
        )}
        title={installed ? "Installed" : "Needs install"}
      >
        {installed ? "Installed" : "Not installed"}
      </span>
      <span>·</span>
      <span
        className={cn(
          weightsOk ? "text-[var(--color-success)]" : "text-[var(--color-faint)]",
        )}
        title={
          downloaded
            ? "Downloaded"
            : weightsMode === "lazy"
              ? "Downloads on first use"
              : "Needs download"
        }
      >
        {weightsLabel}
      </span>
      {active ? (
        <>
          <span>·</span>
          <span className="text-[var(--color-accent)]">
            {loaded ? "Loaded" : "Ready"}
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
    job.phase === "queued"
      ? job.message || "Queued"
      : job.phase === "done"
        ? job.kind === "download" || job.kind === "install"
          ? "Downloaded"
          : "Deleted"
        : job.phase === "error"
          ? job.kind === "download" || job.kind === "install"
            ? "Download failed"
            : "Delete failed"
          : job.kind === "download" || job.kind === "install"
            ? "Downloading"
            : "Deleting";

  return (
    <button
      type="button"
      onClick={onOpen}
      className={cn(
        "mt-2 w-full rounded-[8px] border px-2 py-1.5 text-left transition-colors",
        job.phase === "running" &&
          "border-[var(--color-accent)]/35 bg-[var(--color-accent-soft)]",
        job.phase === "queued" &&
          "border-[var(--color-border)] bg-[var(--color-inset)]",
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
          ) : job.phase === "queued" ? (
            <DownloadSimple size={11} className="text-[var(--color-muted)]" />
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
