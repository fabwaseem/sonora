import {
  ArrowsClockwise,
  CheckCircle,
  CircleNotch,
  DownloadSimple,
  Package,
  Trash,
  Waveform,
  X,
} from "@phosphor-icons/react";
import { useState } from "react";
import { Button } from "@/components/ui/button";
import {
  EngineJobBadge,
  EngineJobDialog,
  EngineStatusDots,
  type EngineJobKind,
} from "@/components/EngineJobDialog";
import type { EngineJobsApi } from "@/hooks/useEngineJobs";
import {
  DELETABLE,
  INSTALLABLE,
  MODEL_SIZE_LABEL,
  enginePrimaryAction,
  engineWeightsStatusMode,
  type EngineInfo,
} from "@/lib/backend";
import { checkForAppUpdate } from "@/lib/updater";
import { cn } from "@/lib/utils";

interface EngineManagerProps {
  open: boolean;
  engines: EngineInfo[];
  activeName: string | null;
  switchingTo: string | null;
  jobsApi: EngineJobsApi;
  /** Which job sheet is open (confirm / details). */
  sheet: {
    kind: EngineJobKind;
    name: string;
    displayName: string;
    /** Skip the confirm step (e.g. auto-download after install). */
    autoStart?: boolean;
  } | null;
  onOpenSheet: (sheet: {
    kind: EngineJobKind;
    name: string;
    displayName: string;
    autoStart?: boolean;
  }) => void;
  onCloseSheet: () => void;
  onClose: () => void;
  onSwitch: (name: string) => Promise<void>;
}

export function EngineManager({
  open,
  engines,
  activeName,
  switchingTo,
  jobsApi,
  sheet,
  onOpenSheet,
  onCloseSheet,
  onClose,
  onSwitch,
}: EngineManagerProps) {
  const [updateMsg, setUpdateMsg] = useState<string | null>(null);
  const [updateBusy, setUpdateBusy] = useState(false);

  if (!open && !sheet) return null;

  const runUpdateCheck = async () => {
    setUpdateBusy(true);
    setUpdateMsg(null);
    try {
      const msg = await checkForAppUpdate(true);
      if (msg) setUpdateMsg(msg);
    } finally {
      setUpdateBusy(false);
    }
  };

  const runPrimary = async (engine: EngineInfo) => {
    const action = enginePrimaryAction(engine);
    const existing = jobsApi.jobForEngine(engine.name);
    if (existing?.phase === "running") {
      onOpenSheet({
        kind: existing.kind,
        name: engine.name,
        displayName: engine.display_name,
      });
      return;
    }
    if (action === "active") return;
    if (action === "install") {
      onOpenSheet({
        kind: "install",
        name: engine.name,
        displayName: engine.display_name,
      });
      return;
    }
    if (action === "download") {
      onOpenSheet({
        kind: "download",
        name: engine.name,
        displayName: engine.display_name,
      });
      return;
    }
    await onSwitch(engine.name);
  };

  const sheetJob = sheet
    ? Object.values(jobsApi.jobs).find(
        (j) => j.engineName === sheet.name && j.kind === sheet.kind,
      ) ?? null
    : null;

  return (
    <>
      {open ? (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center p-4"
          role="dialog"
          aria-modal="true"
        >
          <div
            className="absolute inset-0 bg-black/65 backdrop-blur-[2px]"
            onClick={() => !switchingTo && onClose()}
          />
          <div className="panel relative flex max-h-[min(820px,92vh)] w-full max-w-3xl flex-col overflow-hidden p-0">
            <div className="flex items-start justify-between gap-3 border-b border-[var(--color-border)] px-5 py-4">
              <div>
                <div className="mb-1 inline-flex items-center gap-1.5 rounded-full border border-[var(--color-border)] bg-[var(--color-accent-soft)] px-2.5 py-0.5 text-[10px] font-semibold uppercase tracking-[0.14em] text-[var(--color-accent)]">
                  <Waveform size={11} weight="bold" />
                  Engines
                </div>
                <h2 className="font-[family-name:var(--font-display)] text-[20px] font-semibold tracking-tight text-[var(--color-fg)]">
                  Model manager
                </h2>
                <p className="mt-1 max-w-xl text-[12px] leading-relaxed text-[var(--color-muted)]">
                  <span className="text-[var(--color-fg)]">Install</span> = Python
                  env · <span className="text-[var(--color-fg)]">Download</span> =
                  model weights · jobs run in the background so you can keep
                  generating.
                </p>
              </div>
              <Button
                variant="ghost"
                size="icon-sm"
                icon={X}
                disabled={Boolean(switchingTo)}
                onClick={onClose}
                title="Close"
              />
            </div>

            <div className="min-h-0 flex-1 space-y-2 overflow-auto p-4">
              {engines.map((engine) => {
                const action = enginePrimaryAction(engine);
                const isActive = engine.name === activeName || engine.active;
                const switching = switchingTo === engine.name;
                const size = MODEL_SIZE_LABEL[engine.name];
                const job = jobsApi.jobForEngine(engine.name);
                const canDelete =
                  DELETABLE.has(engine.name) &&
                  engine.downloaded &&
                  !isActive &&
                  job?.phase !== "running";
                const canUninstall =
                  INSTALLABLE.has(engine.name) &&
                  engine.installed &&
                  !isActive &&
                  job?.phase !== "running";

                return (
                  <div
                    key={engine.name}
                    className={cn(
                      "inset flex flex-col gap-2 p-3 sm:flex-row sm:items-stretch sm:justify-between",
                      isActive && "border-[var(--color-accent)]/40",
                      job?.phase === "running" && "border-[var(--color-accent)]/25",
                    )}
                  >
                    <div className="min-w-0 flex-1">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="text-[13px] font-medium text-[var(--color-fg)]">
                          {engine.display_name}
                        </span>
                        {isActive ? (
                          <span className="rounded-full border border-[var(--color-accent)]/35 bg-[var(--color-accent-soft)] px-2 py-0.5 text-[10px] font-semibold uppercase tracking-[0.1em] text-[var(--color-accent)]">
                            Active
                          </span>
                        ) : null}
                        {size ? (
                          <span className="font-mono text-[10px] text-[var(--color-faint)]">
                            {size}
                          </span>
                        ) : null}
                      </div>
                      <p className="mt-1 text-[11px] leading-relaxed text-[var(--color-muted)]">
                        {engine.description}
                      </p>
                      <div className="mt-2">
                        <EngineStatusDots
                          installed={engine.installed}
                          downloaded={engine.downloaded}
                          loaded={engine.loaded}
                          active={isActive}
                          weightsMode={engineWeightsStatusMode(engine)}
                        />
                      </div>
                      {job ? (
                        <EngineJobBadge
                          job={job}
                          onOpen={() =>
                            onOpenSheet({
                              kind: job.kind,
                              name: engine.name,
                              displayName: engine.display_name,
                            })
                          }
                        />
                      ) : null}
                    </div>

                    <div className="flex shrink-0 flex-wrap items-center gap-1.5 sm:flex-col sm:items-stretch">
                      <Button
                        size="sm"
                        title={
                          action === "install"
                            ? "Install isolated Python packages (not model weights)"
                            : action === "download"
                              ? "Download model weights into the shared cache (with progress)"
                              : action === "switch"
                                ? "Make this the active engine"
                                : undefined
                        }
                        disabled={
                          Boolean(switchingTo) ||
                          (action === "active" && job?.phase !== "running")
                        }
                        icon={
                          switching || job?.phase === "running"
                            ? CircleNotch
                            : action === "install"
                              ? Package
                              : action === "download"
                                ? DownloadSimple
                                : action === "active"
                                  ? CheckCircle
                                  : Waveform
                        }
                        className={
                          switching || job?.phase === "running"
                            ? "[&_svg]:animate-spin"
                            : undefined
                        }
                        onClick={() => void runPrimary(engine)}
                      >
                        {switching
                          ? "Switching…"
                          : job?.phase === "running"
                            ? "In progress"
                            : action === "active"
                              ? "Current"
                              : action === "install"
                                ? "Install env"
                                : action === "download"
                                  ? "Download weights"
                                  : "Switch"}
                      </Button>

                      <div className="flex gap-1.5">
                        {canDelete ? (
                          <Button
                            variant="secondary"
                            size="sm"
                            icon={Trash}
                            title="Delete weights"
                            disabled={Boolean(switchingTo)}
                            onClick={() =>
                              onOpenSheet({
                                kind: "delete-weights",
                                name: engine.name,
                                displayName: engine.display_name,
                              })
                            }
                          >
                            Weights
                          </Button>
                        ) : null}
                        {canUninstall ? (
                          <Button
                            variant="danger"
                            size="sm"
                            icon={Package}
                            title="Uninstall environment"
                            disabled={Boolean(switchingTo)}
                            onClick={() =>
                              onOpenSheet({
                                kind: "uninstall",
                                name: engine.name,
                                displayName: engine.display_name,
                              })
                            }
                          >
                            Uninstall
                          </Button>
                        ) : null}
                      </div>
                    </div>
                  </div>
                );
              })}
            </div>

            <div className="flex flex-wrap items-center justify-between gap-2 border-t border-[var(--color-border)] px-5 py-3">
              <p className="min-w-0 flex-1 text-[11px] leading-relaxed text-[var(--color-faint)]">
                <span className="text-[var(--color-muted)]">Install env</span> —
                Chatterbox, OmniVoice, VoxCPM, Qwen (isolated packages).{" "}
                <span className="text-[var(--color-muted)]">Download weights</span>{" "}
                — VibeVoice, Kokoro, Chatterbox, OmniVoice, VoxCPM, Qwen (progress
                bar). After Install, weight download starts automatically when
                needed.
                {updateMsg ? (
                  <span className="mt-1 block text-[var(--color-muted)]">
                    {updateMsg}
                  </span>
                ) : null}
              </p>
              <Button
                variant="secondary"
                size="sm"
                icon={updateBusy ? CircleNotch : ArrowsClockwise}
                disabled={updateBusy}
                className={cn(updateBusy && "[&_svg]:animate-spin")}
                onClick={() => void runUpdateCheck()}
              >
                {updateBusy ? "Checking…" : "Check for updates"}
              </Button>
            </div>
          </div>
        </div>
      ) : null}

      {sheet ? (
        <EngineJobDialog
          kind={sheet.kind}
          engineName={sheet.name}
          displayName={sheet.displayName}
          job={sheetJob}
          autoStart={sheet.autoStart}
          onStart={async () => {
            await jobsApi.startJob(sheet.kind, sheet.name, sheet.displayName);
          }}
          onHide={onCloseSheet}
          onCancel={
            sheet.kind === "download"
              ? async () => {
                  await jobsApi.cancelJob("download", sheet.name);
                }
              : undefined
          }
          onDismiss={() => {
            const key = `${sheet.kind}:${sheet.name}`;
            jobsApi.dismissJob(key);
            onCloseSheet();
          }}
        />
      ) : null}
    </>
  );
}
