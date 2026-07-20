import {
  CheckCircle,
  CircleNotch,
  DownloadSimple,
  Microphone,
  Trash,
  Waveform,
  X,
} from "@phosphor-icons/react";
import { type EngineJobKind } from "@/components/EngineJobDialog";
import { Button } from "@/components/ui/button";
import type { EngineJobsApi } from "@/hooks/useEngineJobs";
import {
  ASR_DOWNLOADABLE,
  ASR_TIER_LABEL,
  DELETABLE,
  MODEL_SIZE_LABEL,
  asrPrimaryAction,
  type AsrEngineInfo,
} from "@/lib/backend";
import { cn } from "@/lib/utils";

interface AsrManagerProps {
  open: boolean;
  engines: AsrEngineInfo[];
  activeName: string | null;
  switchingTo: string | null;
  busy?: boolean;
  jobsApi: EngineJobsApi;
  onOpenSheet: (sheet: {
    kind: EngineJobKind;
    name: string;
    displayName: string;
    autoStart?: boolean;
  }) => void;
  onOpenDownloads?: () => void;
  onClose: () => void;
  onSwitch: (name: string) => Promise<void>;
}

export function AsrManager({
  open,
  engines,
  activeName,
  switchingTo,
  busy = false,
  jobsApi,
  onOpenSheet,
  onOpenDownloads,
  onClose,
  onSwitch,
}: AsrManagerProps) {
  if (!open) return null;

  const runPrimary = async (engine: AsrEngineInfo) => {
    const action = asrPrimaryAction(engine);
    const existing = jobsApi.jobForEngine(engine.name);
    if (existing?.phase === "running" || existing?.phase === "queued") {
      onOpenDownloads?.();
      return;
    }
    if (action === "active") return;
    if (action === "download") {
      await jobsApi.startJob("download", engine.name, engine.display_name);
      onOpenDownloads?.();
      return;
    }
    await onSwitch(engine.name);
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center p-4"
      role="dialog"
      aria-modal="true"
      aria-labelledby="asr-manager-title"
    >
      <div
        className="absolute inset-0 bg-black/65 backdrop-blur-[2px]"
        onClick={() => !switchingTo && onClose()}
      />
      <div className="panel relative flex max-h-[min(820px,92vh)] w-full max-w-3xl flex-col overflow-hidden p-0">
        <div className="flex items-start justify-between gap-3 border-b border-[var(--color-border)] px-5 py-4">
          <div>
            <div className="mb-1 inline-flex items-center gap-1.5 rounded-full border border-[var(--color-border)] bg-[var(--color-accent-soft)] px-2.5 py-0.5 text-[10px] font-semibold uppercase tracking-[0.14em] text-[var(--color-accent)]">
              <Microphone size={11} weight="bold" />
              Speech to text
            </div>
            <h2
              id="asr-manager-title"
              className="font-[family-name:var(--font-display)] text-[20px] font-semibold tracking-tight text-[var(--color-fg)]"
            >
              Transcription models
            </h2>
            <p className="mt-1 max-w-xl text-[12px] leading-relaxed text-[var(--color-muted)]">
              {busy
                ? "Finish transcription before switching models."
                : "Choose a model, then download or switch."}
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
            const action = asrPrimaryAction(engine);
            const isActive = engine.name === activeName || engine.active;
            const switching = switchingTo === engine.name;
            const size = engine.size || MODEL_SIZE_LABEL[engine.name] || "";
            const tier = ASR_TIER_LABEL[engine.tier] ?? engine.tier;
            const job = jobsApi.jobForEngine(engine.name);
            const setupBusy =
              job?.phase === "running" || job?.phase === "queued";
            const canDelete =
              DELETABLE.has(engine.name) &&
              ASR_DOWNLOADABLE.has(engine.name) &&
              (engine.downloaded || Boolean(engine.partial)) &&
              (!isActive || Boolean(engine.partial)) &&
              !setupBusy;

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
                    {tier ? (
                      <span className="rounded-full bg-[var(--color-surface-2)] px-2 py-0.5 text-[10px] text-[var(--color-muted)]">
                        {tier}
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
                  <div className="mt-2 flex flex-wrap gap-1.5 text-[10px] text-[var(--color-faint)]">
                    <span>
                      {job?.phase === "running"
                        ? "Downloading"
                        : job?.phase === "queued"
                          ? "Pending"
                          : engine.downloaded
                            ? "Downloaded"
                            : engine.partial
                              ? "Incomplete"
                              : "Not downloaded"}
                    </span>
                    {engine.loaded && !setupBusy ? (
                      <span>· Loaded</span>
                    ) : null}
                    {engine.license ? <span>· {engine.license}</span> : null}
                  </div>
                </div>

                <div className="flex shrink-0 flex-col gap-1.5 sm:items-end">
                  <Button
                    size="sm"
                    title={
                      action === "download"
                        ? engine.partial
                          ? "Resume download"
                          : "Download"
                        : action === "switch"
                          ? "Use this model"
                          : undefined
                    }
                    disabled={
                      Boolean(switchingTo) ||
                      busy ||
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

                  {canDelete ? (
                    <Button
                      variant="secondary"
                      size="sm"
                      icon={Trash}
                      title="Delete"
                      disabled={Boolean(switchingTo) || busy}
                      onClick={() =>
                        onOpenSheet({
                          kind: "delete-weights",
                          name: engine.name,
                          displayName: engine.display_name,
                        })
                      }
                    >
                      Delete
                    </Button>
                  ) : null}
                </div>
              </div>
            );
          })}
        </div>

        <div className="border-t border-[var(--color-border)] px-5 py-3">
          <p className="text-[11px] leading-relaxed text-[var(--color-faint)]">
            Tiny / Small — faster · Turbo / Distil — balanced · Large v3 — best
            accuracy
          </p>
        </div>
      </div>
    </div>
  );
}
