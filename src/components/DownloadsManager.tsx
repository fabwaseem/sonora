import type { ReactNode } from "react";
import {
  ArrowClockwise,
  CheckCircle,
  CircleNotch,
  DownloadSimple,
  Microphone,
  Trash,
  Waveform,
  WarningCircle,
  X,
} from "@phosphor-icons/react";
import { Button } from "@/components/ui/button";
import {
  isAsrJobEngine,
  type EngineJob,
  type EngineJobsApi,
} from "@/hooks/useEngineJobs";
import { cn } from "@/lib/utils";

interface DownloadsManagerProps {
  open: boolean;
  jobsApi: EngineJobsApi;
  onClose: () => void;
  /** Open the matching TTS or STT model picker for this engine. */
  onOpenModels: (engineName: string) => void;
}

function JobRow({
  job,
  trailing,
}: {
  job: EngineJob;
  trailing?: ReactNode;
}) {
  const asr = isAsrJobEngine(job.engineName);
  return (
    <div className="inset flex items-center gap-3 px-3.5 py-3">
      <div
        className={cn(
          "flex h-9 w-9 shrink-0 items-center justify-center rounded-full",
          job.phase === "running" &&
            "bg-[var(--color-accent-soft)] text-[var(--color-accent)]",
          job.phase === "queued" &&
            "bg-[var(--color-inset)] text-[var(--color-muted)]",
          job.phase === "done" &&
            "bg-[var(--color-success)]/15 text-[var(--color-success)]",
          job.phase === "error" &&
            "bg-[var(--color-danger)]/15 text-[var(--color-danger)]",
        )}
      >
        {job.phase === "running" ? (
          <CircleNotch size={17} className="animate-spin" />
        ) : job.phase === "done" ? (
          <CheckCircle size={17} weight="fill" />
        ) : job.phase === "error" ? (
          <WarningCircle size={17} weight="fill" />
        ) : (
          <DownloadSimple size={17} />
        )}
      </div>
      <div className="min-w-0 flex-1">
        <div className="flex flex-wrap items-center gap-2">
          <span className="text-[13px] font-medium text-[var(--color-fg)]">
            {job.displayName}
          </span>
          <span className="rounded-full bg-[var(--color-surface-2)] px-2 py-0.5 text-[10px] text-[var(--color-muted)]">
            {asr ? "Speech to text" : "Text to speech"}
          </span>
        </div>
        <p className="mt-0.5 truncate text-[12px] text-[var(--color-muted)]">
          {job.phase === "error" ? (job.error ?? job.message) : job.message}
        </p>
        {job.phase === "running" && job.percent != null ? (
          <div className="mt-2.5 h-1.5 overflow-hidden rounded-full bg-[var(--color-border)]">
            <div
              className="h-full rounded-full bg-[var(--color-accent)] transition-[width] duration-300"
              style={{
                width: `${Math.min(100, Math.max(0, job.percent))}%`,
              }}
            />
          </div>
        ) : null}
        {job.phase === "running" && job.meta ? (
          <p className="mt-1.5 font-mono text-[11px] tabular-nums text-[var(--color-faint)]">
            {job.meta}
          </p>
        ) : null}
      </div>
      {trailing ? (
        <div className="flex shrink-0 items-center gap-1">{trailing}</div>
      ) : null}
    </div>
  );
}

export function DownloadsManager({
  open,
  jobsApi,
  onClose,
  onOpenModels,
}: DownloadsManagerProps) {
  if (!open) return null;

  const active = jobsApi.activeDownload;
  const queued = jobsApi.queuedJobs;
  const recent = [...jobsApi.recentDone, ...jobsApi.recentError]
    .filter((j) => j.kind === "download" || j.kind === "install")
    .sort((a, b) => b.startedAt - a.startedAt)
    .slice(0, 8);

  const empty = !active && queued.length === 0 && recent.length === 0;

  return (
    <div
      className="fixed inset-0 z-[60] flex items-center justify-center p-4"
      role="dialog"
      aria-modal="true"
      aria-labelledby="downloads-title"
    >
      <div
        className="absolute inset-0 bg-black/65 backdrop-blur-[2px]"
        onClick={onClose}
      />
      <div className="panel relative flex max-h-[min(760px,92vh)] w-full max-w-2xl flex-col overflow-hidden p-0">
        <div className="flex items-start justify-between gap-3 border-b border-[var(--color-border)] px-6 py-5">
          <div>
            <div className="mb-1.5 inline-flex items-center gap-1.5 rounded-full border border-[var(--color-border)] bg-[var(--color-accent-soft)] px-2.5 py-0.5 text-[10px] font-semibold uppercase tracking-[0.14em] text-[var(--color-accent)]">
              <DownloadSimple size={11} weight="bold" />
              Downloads
            </div>
            <h2
              id="downloads-title"
              className="font-[family-name:var(--font-display)] text-[22px] font-semibold tracking-tight text-[var(--color-fg)]"
            >
              Downloads
            </h2>
            <p className="mt-1 text-[13px] leading-relaxed text-[var(--color-muted)]">
              One download at a time. Others wait in the queue.
            </p>
          </div>
          <Button
            variant="ghost"
            size="icon-sm"
            icon={X}
            onClick={onClose}
            title="Close"
          />
        </div>

        <div className="min-h-0 flex-1 space-y-5 overflow-auto p-5">
          {empty ? (
            <div className="flex flex-col items-center justify-center gap-2 py-16 text-center">
              <DownloadSimple
                size={32}
                className="text-[var(--color-faint)]"
              />
              <p className="text-[13px] text-[var(--color-muted)]">
                No downloads right now
              </p>
            </div>
          ) : null}

          {active ? (
            <section className="space-y-2.5">
              <h3 className="text-[11px] font-semibold uppercase tracking-[0.12em] text-[var(--color-faint)]">
                In progress
              </h3>
              <JobRow
                job={active}
                trailing={
                  <>
                    <Button
                      size="icon-sm"
                      variant="secondary"
                      icon={
                        isAsrJobEngine(active.engineName)
                          ? Microphone
                          : Waveform
                      }
                      title="Open models"
                      aria-label="Open models"
                      onClick={() => {
                        onOpenModels(active.engineName);
                        onClose();
                      }}
                    />
                    <Button
                      size="icon-sm"
                      variant="danger"
                      icon={Trash}
                      title="Cancel download"
                      aria-label="Cancel download"
                      onClick={() =>
                        void jobsApi.cancelJob(active.kind, active.engineName)
                      }
                    />
                  </>
                }
              />
            </section>
          ) : null}

          {queued.length > 0 ? (
            <section className="space-y-2.5">
              <h3 className="text-[11px] font-semibold uppercase tracking-[0.12em] text-[var(--color-faint)]">
                Queue ({queued.length})
              </h3>
              {queued.map((job) => (
                <JobRow
                  key={job.id}
                  job={job}
                  trailing={
                    <Button
                      size="icon-sm"
                      variant="secondary"
                      icon={X}
                      title="Remove from queue"
                      aria-label="Remove from queue"
                      onClick={() => jobsApi.removeFromQueue(job.engineName)}
                    />
                  }
                />
              ))}
            </section>
          ) : null}

          {recent.length > 0 ? (
            <section className="space-y-2.5">
              <h3 className="text-[11px] font-semibold uppercase tracking-[0.12em] text-[var(--color-faint)]">
                Recent
              </h3>
              {recent.map((job) => (
                <JobRow
                  key={job.id}
                  job={job}
                  trailing={
                    <>
                      {job.phase === "error" &&
                      (job.kind === "download" || job.kind === "install") ? (
                        <Button
                          size="icon-sm"
                          icon={ArrowClockwise}
                          title="Retry download"
                          aria-label="Retry download"
                          onClick={() =>
                            void jobsApi.startJob(
                              job.kind,
                              job.engineName,
                              job.displayName,
                              { forceFresh: true },
                            )
                          }
                        />
                      ) : null}
                      <Button
                        size="icon-sm"
                        variant="secondary"
                        icon={
                          isAsrJobEngine(job.engineName) ? Microphone : Waveform
                        }
                        title="Open models"
                        aria-label="Open models"
                        onClick={() => {
                          onOpenModels(job.engineName);
                          onClose();
                        }}
                      />
                      <Button
                        size="icon-sm"
                        variant="ghost"
                        icon={X}
                        title="Dismiss"
                        aria-label="Dismiss"
                        onClick={() => jobsApi.dismissJob(job.id)}
                      />
                    </>
                  }
                />
              ))}
            </section>
          ) : null}
        </div>
      </div>
    </div>
  );
}
