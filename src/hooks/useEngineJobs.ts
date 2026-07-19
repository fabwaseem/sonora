import { useCallback, useEffect, useRef, useState } from "react";
import {
  formatBytes,
  formatEta,
  formatSpeed,
  type BackendClient,
} from "@/lib/backend";
import type { EngineJobKind } from "@/components/EngineJobDialog";

export type JobPhase = "running" | "done" | "error";

export interface EngineJob {
  id: string;
  kind: EngineJobKind;
  engineName: string;
  displayName: string;
  phase: JobPhase;
  percent: number | null;
  message: string;
  meta: string | null;
  error: string | null;
  log: string[];
  startedAt: number;
}

function jobKey(kind: EngineJobKind, engineName: string) {
  return `${kind}:${engineName}`;
}

export function useEngineJobs(
  client: BackendClient,
  onSettled: (job: EngineJob) => void,
) {
  const [jobs, setJobs] = useState<Record<string, EngineJob>>({});
  const timers = useRef<Map<string, number>>(new Map());
  const started = useRef<Set<string>>(new Set());
  const seenDownloading = useRef<Set<string>>(new Set());
  const startedAtRef = useRef<Map<string, number>>(new Map());
  const onSettledRef = useRef(onSettled);
  onSettledRef.current = onSettled;

  const clearTimer = useCallback((key: string) => {
    const t = timers.current.get(key);
    if (t != null) {
      window.clearTimeout(t);
      timers.current.delete(key);
    }
  }, []);

  const patch = useCallback((key: string, partial: Partial<EngineJob>) => {
    setJobs((prev) => {
      const cur = prev[key];
      if (!cur) return prev;
      return { ...prev, [key]: { ...cur, ...partial } };
    });
  }, []);

  const finish = useCallback(
    (key: string, phase: "done" | "error", extra: Partial<EngineJob> = {}) => {
      clearTimer(key);
      started.current.delete(key);
      seenDownloading.current.delete(key);
      startedAtRef.current.delete(key);
      setJobs((prev) => {
        const cur = prev[key];
        if (!cur) return prev;
        const next = { ...cur, phase, ...extra };
        // Defer so state commit lands before follow-up jobs (e.g. auto-download).
        queueMicrotask(() => {
          if (phase === "done") onSettledRef.current(next);
        });
        return { ...prev, [key]: next };
      });
    },
    [clearTimer],
  );

  const poll = useCallback(
    async (key: string, kind: EngineJobKind, engineName: string) => {
      try {
        if (kind === "install") {
          const s = await client.getInstallStatus(engineName);
          patch(key, { log: s.log ?? [], message: "Installing packages…" });
          if (s.state === "installing") {
            timers.current.set(
              key,
              window.setTimeout(() => void poll(key, kind, engineName), 1000),
            );
          } else if (s.state === "installed") {
            finish(key, "done", { message: "Installed", percent: 100 });
          } else if (s.state === "error") {
            finish(key, "error", { error: "Install failed — see log", message: "Failed" });
          }
          return;
        }

        if (kind === "download") {
          const s = await client.getDownloadStatus(engineName);
          // Don't treat a brief idle snapshot as failure — startDownload may
          // not have flipped the global downloader yet, or a prior "done"
          // state may still be visible for a tick. Only fail after we've
          // actually seen "downloading", or after a short grace window.
          if (s.state === "idle") {
            const ageMs = Date.now() - (startedAtRef.current.get(key) ?? Date.now());
            if (seenDownloading.current.has(key) || ageMs > 4000) {
              finish(key, "error", {
                error:
                  "Download interrupted (server may have restarted). Open Engines to retry.",
                message: "Interrupted",
              });
              return;
            }
            patch(key, {
              message: "Starting download…",
              log: s.log ?? [],
            });
            timers.current.set(
              key,
              window.setTimeout(() => void poll(key, kind, engineName), 400),
            );
            return;
          }
          if (s.state === "downloading") {
            seenDownloading.current.add(key);
          }
          // Ignore status for a different engine while ours should be running.
          if (s.engine && s.engine !== engineName && s.state === "downloading") {
            patch(key, {
              message: `Waiting — ${s.engine} download in progress…`,
            });
            timers.current.set(
              key,
              window.setTimeout(() => void poll(key, kind, engineName), 1000),
            );
            return;
          }
          const meta = [
            s.percent != null ? `${Math.round(s.percent)}%` : null,
            `${formatBytes(s.downloaded_bytes)}${s.total_bytes ? ` / ${formatBytes(s.total_bytes)}` : ""}`,
            formatSpeed(s.speed_bps),
            `ETA ${formatEta(s.eta_sec)}`,
          ]
            .filter(Boolean)
            .join(" · ");
          patch(key, {
            log: s.log ?? [],
            percent: s.percent,
            message: s.current_file ?? "Downloading…",
            meta,
          });
          if (s.state === "downloading") {
            timers.current.set(
              key,
              window.setTimeout(() => void poll(key, kind, engineName), 1000),
            );
          } else if (s.state === "done") {
            finish(key, "done", { message: "Download complete", percent: 100, meta });
          } else if (s.state === "cancelled") {
            finish(key, "error", {
              error: "Download cancelled",
              message: "Cancelled",
              log: s.log ?? [],
            });
          } else if (s.state === "error") {
            finish(key, "error", {
              error: s.error ?? "Download failed",
              message: "Failed",
              log: s.log ?? [],
            });
          }
          return;
        }

        if (kind === "uninstall") {
          const s = await client.getUninstallStatus(engineName);
          patch(key, { log: s.log ?? [], message: "Uninstalling…" });
          if (s.state === "uninstalling") {
            timers.current.set(
              key,
              window.setTimeout(() => void poll(key, kind, engineName), 800),
            );
          } else if (s.state === "uninstalled") {
            finish(key, "done", { message: "Uninstalled", percent: 100 });
          } else if (s.state === "error") {
            finish(key, "error", { error: s.error ?? "Uninstall failed", message: "Failed" });
          }
          return;
        }

        const s = await client.getDeleteWeightsStatus(engineName);
        patch(key, { log: s.log ?? [], message: "Deleting weights…" });
        if (s.state === "deleting") {
          timers.current.set(
            key,
            window.setTimeout(() => void poll(key, kind, engineName), 800),
          );
        } else if (s.state === "deleted") {
          finish(key, "done", { message: "Weights deleted", percent: 100 });
        } else if (s.state === "error") {
          finish(key, "error", { error: s.error ?? "Delete failed", message: "Failed" });
        }
      } catch (e) {
        finish(key, "error", {
          error: e instanceof Error ? e.message : String(e),
          message: "Failed",
        });
      }
    },
    [client, finish, patch],
  );

  const startJob = useCallback(
    async (kind: EngineJobKind, engineName: string, displayName: string) => {
      const key = jobKey(kind, engineName);
      clearTimer(key);
      started.current.add(key);
      seenDownloading.current.delete(key);
      startedAtRef.current.set(key, Date.now());
      const job: EngineJob = {
        id: key,
        kind,
        engineName,
        displayName,
        phase: "running",
        percent: kind === "download" ? 0 : null,
        message:
          kind === "install"
            ? "Starting install…"
            : kind === "download"
              ? "Starting download…"
              : kind === "uninstall"
                ? "Starting uninstall…"
                : "Starting delete…",
        meta: null,
        error: null,
        log: [],
        startedAt: Date.now(),
      };
      setJobs((prev) => ({ ...prev, [key]: job }));
      try {
        if (kind === "install") await client.startInstall(engineName);
        else if (kind === "download") await client.startDownload(engineName);
        else if (kind === "uninstall") await client.startUninstall(engineName);
        else await client.startDeleteWeights(engineName);
        void poll(key, kind, engineName);
      } catch (e) {
        finish(key, "error", {
          error: e instanceof Error ? e.message : String(e),
          message: "Failed",
        });
      }
      return key;
    },
    [clearTimer, client, finish, poll],
  );

  const cancelJob = useCallback(
    async (kind: EngineJobKind, engineName: string) => {
      const key = jobKey(kind, engineName);
      if (kind !== "download") return;
      try {
        await client.cancelDownload(engineName);
      } catch (e) {
        finish(key, "error", {
          error: e instanceof Error ? e.message : String(e),
          message: "Failed",
        });
        return;
      }
      finish(key, "error", {
        error: "Download cancelled",
        message: "Cancelled",
      });
    },
    [client, finish],
  );

  const dismissJob = useCallback((key: string) => {
    clearTimer(key);
    started.current.delete(key);
    seenDownloading.current.delete(key);
    startedAtRef.current.delete(key);
    setJobs((prev) => {
      const next = { ...prev };
      delete next[key];
      return next;
    });
  }, [clearTimer]);

  /** Re-attach UI to a download already running on the server (e.g. after Hide + remount). */
  const adoptDownload = useCallback(
    (engineName: string, displayName: string) => {
      const key = jobKey("download", engineName);
      if (timers.current.has(key)) return;
      started.current.add(key);
      startedAtRef.current.set(key, Date.now());
      setJobs((prev) => {
        if (prev[key]?.phase === "running") return prev;
        return {
          ...prev,
          [key]: {
            id: key,
            kind: "download",
            engineName,
            displayName,
            phase: "running",
            percent: 0,
            message: "Downloading…",
            meta: null,
            error: null,
            log: [],
            startedAt: Date.now(),
          },
        };
      });
      void poll(key, "download", engineName);
    },
    [poll],
  );

  const jobForEngine = useCallback(
    (engineName: string) => {
      const forEngine = Object.values(jobs).filter((j) => j.engineName === engineName);
      return (
        forEngine.find((j) => j.phase === "running") ??
        forEngine.find((j) => j.phase === "error") ??
        // Prefer a live download badge over a stale "Installed" strip.
        forEngine.find((j) => j.kind === "download" && j.phase === "done") ??
        forEngine.find((j) => j.phase === "done") ??
        null
      );
    },
    [jobs],
  );

  const runningJobs = Object.values(jobs).filter((j) => j.phase === "running");
  const recentDone = Object.values(jobs).filter((j) => j.phase === "done");
  const recentError = Object.values(jobs).filter((j) => j.phase === "error");

  useEffect(() => {
    return () => {
      for (const t of timers.current.values()) window.clearTimeout(t);
      timers.current.clear();
    };
  }, []);

  return {
    jobs,
    runningJobs,
    recentDone,
    recentError,
    startJob,
    cancelJob,
    dismissJob,
    adoptDownload,
    jobForEngine,
  };
}

export type EngineJobsApi = ReturnType<typeof useEngineJobs>;
