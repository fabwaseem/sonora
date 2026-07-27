import { useEffect, useMemo, useState } from "react";
import {
  CheckCircle,
  CircleNotch,
  DownloadSimple,
  Trash,
  Waveform,
  X,
} from "@phosphor-icons/react";
import { type EngineJobKind } from "@/components/EngineJobDialog";
import { Button } from "@/components/ui/button";
import { ModalShell } from "@/components/ui/modal-shell";
import { StudioStagger, StudioStaggerItem } from "@/components/ui/studio-fade";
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

type AsrFamily = "whisper" | "nvidia";

const FAMILY_TABS: { id: AsrFamily; label: string; blurb: string }[] = [
  {
    id: "whisper",
    label: "Whisper",
    blurb: "Tiny / Small — faster · Turbo / Distil — balanced · Large v3 — best accuracy",
  },
  {
    id: "nvidia",
    label: "NVIDIA",
    blurb: "Parakeet — fast offline · Nemotron — low-latency streaming partials",
  },
];

function asrFamily(name: string): AsrFamily {
  const n = name.toLowerCase();
  if (
    n.startsWith("parakeet") ||
    n.startsWith("nemotron") ||
    n.includes("sherpa")
  ) {
    return "nvidia";
  }
  return "whisper";
}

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
  const [family, setFamily] = useState<AsrFamily>("whisper");

  const byFamily = useMemo(() => {
    const whisper: AsrEngineInfo[] = [];
    const nvidia: AsrEngineInfo[] = [];
    for (const eng of engines) {
      if (asrFamily(eng.name) === "nvidia") nvidia.push(eng);
      else whisper.push(eng);
    }
    return { whisper, nvidia };
  }, [engines]);

  // Prefer the tab that holds the active model when the modal opens.
  useEffect(() => {
    if (!open) return;
    const active = activeName || engines.find((e) => e.active)?.name;
    if (active) setFamily(asrFamily(active));
  }, [open, activeName, engines]);

  const visible = byFamily[family];
  const activeIdx = FAMILY_TABS.findIndex((t) => t.id === family);
  const footer = FAMILY_TABS[activeIdx]?.blurb ?? "";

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
    <ModalShell
      open={open}
      onClose={onClose}
      backdropDisabled={Boolean(switchingTo)}
      labelledBy="asr-manager-title"
    >
      <div className="panel relative flex max-h-[min(820px,92vh)] w-full flex-col overflow-hidden p-0">
        <div className="flex items-start justify-between gap-3 border-b border-[var(--color-border)] px-5 py-4">
          <div>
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

        <div className="border-b border-[var(--color-border)] px-4 pt-3 pb-3">
          <div
            role="tablist"
            aria-label="Model family"
            className="relative flex w-full flex-row items-stretch rounded-[12px] bg-[var(--color-inset)] p-1"
          >
            <div
              aria-hidden
              className="pointer-events-none absolute top-1 bottom-1 rounded-[9px] bg-[var(--color-surface)] shadow-[0_1px_2px_rgba(0,0,0,0.12)] transition-[left] duration-200 ease-out"
              style={{
                left: `calc(0.25rem + ${activeIdx} * ((100% - 0.5rem) / ${FAMILY_TABS.length}))`,
                width: `calc((100% - 0.5rem) / ${FAMILY_TABS.length})`,
              }}
            />
            {FAMILY_TABS.map((tab) => {
              const active = family === tab.id;
              const count = byFamily[tab.id].length;
              const hasActive = byFamily[tab.id].some(
                (e) => e.name === activeName || e.active,
              );
              return (
                <button
                  key={tab.id}
                  type="button"
                  role="tab"
                  aria-selected={active}
                  onClick={() => setFamily(tab.id)}
                  className={cn(
                    "relative z-[1] flex min-w-0 flex-1 flex-row items-center justify-center gap-1.5 rounded-[9px] px-2 py-2 text-[12px] font-medium transition-colors",
                    active
                      ? "text-[var(--color-fg)]"
                      : "text-[var(--color-muted)] hover:text-[var(--color-fg)]",
                  )}
                >
                  <span>{tab.label}</span>
                  <span
                    className={cn(
                      "rounded-full px-1.5 py-0.5 font-mono text-[10px]",
                      hasActive
                        ? "bg-[var(--color-accent-soft)] text-[var(--color-accent)]"
                        : "bg-[var(--color-surface-2)] text-[var(--color-faint)]",
                    )}
                  >
                    {count}
                  </span>
                </button>
              );
            })}
          </div>
        </div>

        <StudioStagger
          key={family}
          className="min-h-0 flex-1 space-y-2 overflow-auto p-4"
        >
          {visible.length === 0 ? (
            <div className="rounded-[12px] border border-dashed border-[var(--color-border)] px-4 py-10 text-center">
              <p className="text-[13px] text-[var(--color-muted)]">
                No {family === "whisper" ? "Whisper" : "NVIDIA"} models in the
                catalog yet.
              </p>
            </div>
          ) : (
            visible.map((engine) => {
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
                <StudioStaggerItem
                  key={engine.name}
                  className={cn(
                    "inset flex flex-row items-stretch justify-between gap-2 p-3",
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

                  <div className="flex shrink-0 flex-col items-end gap-1.5">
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
                </StudioStaggerItem>
              );
            })
          )}
        </StudioStagger>

        <div className="border-t border-[var(--color-border)] px-5 py-3">
          <p className="text-[11px] leading-relaxed text-[var(--color-faint)]">
            {footer}
          </p>
        </div>
      </div>
    </ModalShell>
  );
}
