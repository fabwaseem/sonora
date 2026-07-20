import {
  ArrowsClockwise,
  CheckCircle,
  CircleNotch,
  DownloadSimple,
  Trash,
  Waveform,
  X,
} from "@phosphor-icons/react";
import { useState } from "react";
import { Button } from "@/components/ui/button";
import {
  EngineJobDialog,
  type EngineJobKind,
} from "@/components/EngineJobDialog";
import type { EngineJobsApi } from "@/hooks/useEngineJobs";
import {
  DELETABLE,
  INSTALLABLE,
  MODEL_SIZE_LABEL,
  engineDownloadJobKind,
  enginePrimaryAction,
  engineStatusLabel,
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
  onOpenDownloads?: () => void;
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
  onOpenDownloads,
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
    if (existing?.phase === "running" || existing?.phase === "queued") {
      if (
        (existing.kind === "download" || existing.kind === "install") &&
        onOpenDownloads
      ) {
        onOpenDownloads();
        return;
      }
      onOpenSheet({
        kind: existing.kind,
        name: engine.name,
        displayName: engine.display_name,
      });
      return;
    }
    if (action === "active") return;
    if (action === "download") {
      const kind = engineDownloadJobKind(engine) ?? "download";
      await jobsApi.startJob(kind, engine.name, engine.display_name);
      onOpenDownloads?.();
      return;
    }
    await onSwitch(engine.name);
  };

  const openRemove = (engine: EngineInfo) => {
    if (
      DELETABLE.has(engine.name) &&
      (engine.downloaded || Boolean(engine.partial))
    ) {
      onOpenSheet({
        kind: "delete-weights",
        name: engine.name,
        displayName: engine.display_name,
      });
      return;
    }
    if (INSTALLABLE.has(engine.name) && engine.installed) {
      onOpenSheet({
        kind: "uninstall",
        name: engine.name,
        displayName: engine.display_name,
      });
    }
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
                  Models
                </h2>
                <p className="mt-1 max-w-xl text-[12px] leading-relaxed text-[var(--color-muted)]">
                  Download a model to use it, or delete it to free space.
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
                const setupBusy =
                  job?.phase === "running" || job?.phase === "queued";
                const status =
                  job?.phase === "running"
                    ? "Downloading"
                    : job?.phase === "queued"
                      ? "Pending"
                      : engine.partial
                        ? "Incomplete"
                        : engineStatusLabel(engine, isActive);
                const canRemove =
                  !setupBusy &&
                  ((DELETABLE.has(engine.name) &&
                    (Boolean(engine.partial) ||
                      (engine.downloaded && !isActive))) ||
                    (INSTALLABLE.has(engine.name) &&
                      engine.installed &&
                      !isActive));

                return (
                  <div
                    key={engine.name}
                    className={cn(
                      "inset flex flex-col gap-2 p-3 sm:flex-row sm:items-stretch sm:justify-between",
                      isActive && "border-[var(--color-accent)]/40",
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
                      <div
                        className={cn(
                          "mt-2 text-[10px]",
                          status === "Ready" || status === "Loaded"
                            ? "text-[var(--color-success)]"
                            : status === "Downloading" || status === "Pending"
                              ? "text-[var(--color-accent)]"
                              : "text-[var(--color-faint)]",
                        )}
                      >
                        {status}
                      </div>
                    </div>

                    <div className="flex shrink-0 flex-col gap-1.5 sm:items-stretch">
                      <Button
                        size="sm"
                        title={
                          action === "download"
                            ? "Download"
                            : action === "switch"
                              ? "Use this model"
                              : undefined
                        }
                        disabled={
                          Boolean(switchingTo) ||
                          (action === "active" && !setupBusy)
                        }
                        icon={
                          switching || job?.phase === "running"
                            ? CircleNotch
                            : action === "download" || job?.phase === "queued"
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
                            ? "Downloading"
                            : job?.phase === "queued"
                              ? "Pending"
                              : action === "active"
                                ? "Current"
                          : action === "download"
                            ? engine.partial
                              ? "Resume"
                              : "Download"
                            : "Use"}
                      </Button>

                      {canRemove ? (
                        <Button
                          variant="secondary"
                          size="sm"
                          icon={Trash}
                          title="Delete"
                          disabled={Boolean(switchingTo)}
                          onClick={() => openRemove(engine)}
                        >
                          Delete
                        </Button>
                      ) : null}
                    </div>
                  </div>
                );
              })}
            </div>

            <div className="flex flex-wrap items-center justify-end gap-2 border-t border-[var(--color-border)] px-5 py-3">
              {updateMsg ? (
                <p className="mr-auto min-w-0 flex-1 text-[11px] leading-relaxed text-[var(--color-muted)]">
                  {updateMsg}
                </p>
              ) : null}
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

      {sheet &&
      (sheet.kind === "uninstall" || sheet.kind === "delete-weights") ? (
        <EngineJobDialog
          kind={sheet.kind}
          engineName={sheet.name}
          displayName={sheet.displayName}
          job={sheetJob}
          autoStart={sheet.autoStart}
          onStart={async (opts) => {
            await jobsApi.startJob(sheet.kind, sheet.name, sheet.displayName, opts);
          }}
          onHide={onCloseSheet}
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
