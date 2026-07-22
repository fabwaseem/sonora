import { useCallback, useEffect, useRef, useState } from "react";
import {
  ASR_DOWNLOADABLE,
  formatBytes,
  formatEta,
  formatSpeed,
  type BackendClient,
} from "@/lib/backend";
import type { EngineJobKind } from "@/components/EngineJobDialog";

export type JobPhase = "queued" | "running" | "done" | "error";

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
  queuePosition?: number | null;
}

export interface DownloadQueueItem {
  kind: "install" | "download";
  engineName: string;
  displayName: string;
}

function jobKey(kind: EngineJobKind, engineName: string) {
  return `${kind}:${engineName}`;
}

export function isSetupKind(kind: EngineJobKind): kind is "install" | "download" {
  return kind === "install" || kind === "download";
}

export function isAsrJobEngine(engineName: string): boolean {
  return ASR_DOWNLOADABLE.has(engineName);
}

export function useEngineJobs(
  client: BackendClient,
  onSettled: (job: EngineJob) => void,
) {
  const [jobs, setJobs] = useState<Record<string, EngineJob>>({});
  const [queue, setQueue] = useState<DownloadQueueItem[]>([]);

  const timers = useRef<Map<string, number>>(new Map());
  const started = useRef<Set<string>>(new Set());
  const seenDownloading = useRef<Set<string>>(new Set());
  const startedAtRef = useRef<Map<string, number>>(new Map());
  /** Keys that have finished (done/error) — sync, so in-flight polls stop immediately. */
  const terminalRef = useRef<Set<string>>(new Set());
  const onSettledRef = useRef(onSettled);
  const queueRef = useRef<DownloadQueueItem[]>([]);
  const jobsRef = useRef(jobs);
  const pumpLock = useRef(false);

  onSettledRef.current = onSettled;
  queueRef.current = queue;
  jobsRef.current = jobs;

  const clearTimer = useCallback((key: string) => {
    const t = timers.current.get(key);
    if (t != null) {
      window.clearTimeout(t);
      timers.current.delete(key);
    }
  }, []);

  const patch = useCallback((key: string, partial: Partial<EngineJob>) => {
    if (terminalRef.current.has(key)) return;
    setJobs((prev) => {
      const cur = prev[key];
      if (!cur || cur.phase === "done" || cur.phase === "error") return prev;
      return { ...prev, [key]: { ...cur, ...partial } };
    });
  }, []);

  const hasRunningSetup = useCallback((jobMap: Record<string, EngineJob>) => {
    return Object.values(jobMap).some(
      (j) => j.phase === "running" && isSetupKind(j.kind),
    );
  }, []);

  const beginJobRef = useRef<
    (kind: EngineJobKind, engineName: string, displayName: string) => Promise<string>
  >(async () => "");
  const pumpQueueRef = useRef<() => void>(() => {});
  const dismissJobRef = useRef<(key: string) => void>(() => {});

  const finish = useCallback(
    (key: string, phase: "done" | "error", extra: Partial<EngineJob> = {}) => {
      clearTimer(key);
      started.current.delete(key);
      seenDownloading.current.delete(key);
      startedAtRef.current.delete(key);

      // Cancel marks terminal before the API returns — never let a late poll
      // report success after that.
      if (phase === "done" && terminalRef.current.has(key)) return;

      const prevPhase = jobsRef.current[key]?.phase;
      const firstTerminal =
        prevPhase === "running" || prevPhase === "queued" || prevPhase == null;
      terminalRef.current.add(key);

      setJobs((prev) => {
        const cur = prev[key];
        if (!cur) return prev;
        if (cur.phase === "error" && phase === "done") return prev;
        if (cur.phase === "done" && phase === "done") return prev;
        const next = { ...cur, phase, ...extra, queuePosition: null };
        if (firstTerminal) {
          queueMicrotask(() => {
            if (phase === "done") onSettledRef.current(next);
            if (isSetupKind(cur.kind)) pumpQueueRef.current();
          });
        }
        return { ...prev, [key]: next };
      });

      // Success strip ("Ready") auto-clears; errors stay until dismissed.
      if (phase === "done") {
        timers.current.set(
          key,
          window.setTimeout(() => dismissJobRef.current(key), 4500),
        );
      }
    },
    [clearTimer],
  );

  const poll = useCallback(
    async (key: string, kind: EngineJobKind, engineName: string) => {
      if (terminalRef.current.has(key)) return;

      try {
        if (kind === "install") {
          const s = await client.getInstallStatus(engineName);
          if (terminalRef.current.has(key)) return;
          patch(key, { log: s.log ?? [], message: "Downloading…" });
          if (s.state === "installing") {
            timers.current.set(
              key,
              window.setTimeout(() => void poll(key, kind, engineName), 1000),
            );
          } else if (s.state === "installed") {
            finish(key, "done", { message: "Downloaded", percent: 100 });
          } else if (s.state === "error") {
            finish(key, "error", {
              error: "Download failed — see log",
              message: "Failed",
            });
          }
          return;
        }

        if (kind === "download") {
          const s = await client.getDownloadStatus(engineName);
          if (terminalRef.current.has(key)) return;
          if (s.state === "idle") {
            const ageMs =
              Date.now() - (startedAtRef.current.get(key) ?? Date.now());
            if (seenDownloading.current.has(key) || ageMs > 4000) {
              finish(key, "error", {
                error: "Download interrupted. Open Downloads to retry.",
                message: "Interrupted",
              });
              return;
            }
            patch(key, { message: "Starting…", log: s.log ?? [] });
            timers.current.set(
              key,
              window.setTimeout(() => void poll(key, kind, engineName), 400),
            );
            return;
          }
          if (s.state === "downloading") {
            seenDownloading.current.add(key);
          }
          if (s.engine && s.engine !== engineName && s.state === "downloading") {
            patch(key, { message: "Waiting…" });
            timers.current.set(
              key,
              window.setTimeout(() => void poll(key, kind, engineName), 1000),
            );
            return;
          }
          const detail = [
            s.percent != null ? `${Math.round(s.percent)}%` : null,
            `${formatBytes(s.downloaded_bytes)}${s.total_bytes ? ` / ${formatBytes(s.total_bytes)}` : ""}`,
            formatSpeed(s.speed_bps),
            s.eta_sec != null ? `ETA ${formatEta(s.eta_sec)}` : null,
          ]
            .filter(Boolean)
            .join(" · ");
          const percentLabel =
            s.percent != null ? `${Math.round(s.percent)}%` : null;
          patch(key, {
            log: s.log ?? [],
            percent: s.percent,
            message: percentLabel
              ? `Downloading — ${percentLabel}`
              : "Downloading…",
            meta: detail,
          });
          if (terminalRef.current.has(key)) return;
          if (s.state === "downloading") {
            timers.current.set(
              key,
              window.setTimeout(() => void poll(key, kind, engineName), 1000),
            );
          } else if (s.state === "done") {
            finish(key, "done", {
              message: "Downloaded",
              percent: 100,
              meta: detail,
            });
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
          if (terminalRef.current.has(key)) return;
          patch(key, { log: s.log ?? [], message: "Deleting…" });
          if (s.state === "uninstalling") {
            timers.current.set(
              key,
              window.setTimeout(() => void poll(key, kind, engineName), 800),
            );
          } else if (s.state === "uninstalled") {
            finish(key, "done", { message: "Deleted", percent: 100 });
          } else if (s.state === "error") {
            finish(key, "error", {
              error: s.error ?? "Delete failed",
              message: "Failed",
            });
          }
          return;
        }

        const s = await client.getDeleteWeightsStatus(engineName);
        if (terminalRef.current.has(key)) return;
        patch(key, { log: s.log ?? [], message: "Deleting…" });
        if (s.state === "deleting") {
          timers.current.set(
            key,
            window.setTimeout(() => void poll(key, kind, engineName), 800),
          );
        } else if (s.state === "deleted") {
          finish(key, "done", { message: "Deleted", percent: 100 });
        } else if (s.state === "error") {
          finish(key, "error", {
            error: s.error ?? "Delete failed",
            message: "Failed",
          });
        }
      } catch (e) {
        if (terminalRef.current.has(key)) return;
        finish(key, "error", {
          error: e instanceof Error ? e.message : String(e),
          message: "Failed",
        });
      }
    },
    [client, finish, patch],
  );

  const beginJob = useCallback(
    async (
      kind: EngineJobKind,
      engineName: string,
      displayName: string,
      opts?: { forceFresh?: boolean },
    ) => {
      const key = jobKey(kind, engineName);
      clearTimer(key);
      terminalRef.current.delete(key);
      started.current.add(key);
      seenDownloading.current.delete(key);
      startedAtRef.current.set(key, Date.now());
      setJobs((prev) => ({
        ...prev,
        [key]: {
          id: key,
          kind,
          engineName,
          displayName,
          phase: "running",
          percent: kind === "download" ? 0 : null,
          message: isSetupKind(kind) ? "Starting…" : "Starting delete…",
          meta: null,
          error: null,
          log: [],
          startedAt: Date.now(),
          queuePosition: null,
        },
      }));
      try {
        if (kind === "install") await client.startInstall(engineName);
        else if (kind === "download")
          await client.startDownload(engineName, {
            forceFresh: opts?.forceFresh,
          });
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
  beginJobRef.current = beginJob;

  const pumpQueue = useCallback(() => {
    if (pumpLock.current) return;
    pumpLock.current = true;
    queueMicrotask(() => {
      pumpLock.current = false;
      if (hasRunningSetup(jobsRef.current)) return;
      const q = queueRef.current;
      if (q.length === 0) return;
      const [next, ...rest] = q;
      queueRef.current = rest;
      setQueue(rest);
      setJobs((prev) => {
        const nextMap = { ...prev };
        for (const [k, j] of Object.entries(nextMap)) {
          if (j.engineName === next.engineName && j.phase === "queued") {
            delete nextMap[k];
          }
        }
        rest.forEach((item, i) => {
          for (const [k, j] of Object.entries(nextMap)) {
            if (j.engineName === item.engineName && j.phase === "queued") {
              nextMap[k] = {
                ...j,
                queuePosition: i + 1,
                message: i === 0 ? "Next in queue" : `Queued (#${i + 1})`,
              };
            }
          }
        });
        return nextMap;
      });
      void beginJobRef.current(next.kind, next.engineName, next.displayName);
    });
  }, [hasRunningSetup]);
  pumpQueueRef.current = pumpQueue;

  const enqueueSetup = useCallback(
    (kind: "install" | "download", engineName: string, displayName: string) => {
      const key = jobKey(kind, engineName);
      const nextQueue = [...queueRef.current, { kind, engineName, displayName }];
      queueRef.current = nextQueue;
      setQueue(nextQueue);
      const pos = nextQueue.length;
      setJobs((prev) => ({
        ...prev,
        [key]: {
          id: key,
          kind,
          engineName,
          displayName,
          phase: "queued",
          percent: null,
          message: pos === 1 ? "Next in queue" : `Queued (#${pos})`,
          meta: null,
          error: null,
          log: [],
          startedAt: Date.now(),
          queuePosition: pos,
        },
      }));
      return key;
    },
    [],
  );

  const startJob = useCallback(
    async (
      kind: EngineJobKind,
      engineName: string,
      displayName: string,
      opts?: { forceFresh?: boolean },
    ) => {
      if (!isSetupKind(kind)) {
        return beginJob(kind, engineName, displayName, opts);
      }

      const current = jobsRef.current;
      const runningSelf = Object.values(current).find(
        (j) =>
          j.engineName === engineName &&
          j.phase === "running" &&
          isSetupKind(j.kind),
      );
      if (runningSelf) return runningSelf.id;

      if (queueRef.current.some((q) => q.engineName === engineName)) {
        const existing = Object.values(current).find(
          (j) => j.engineName === engineName && j.phase === "queued",
        );
        return existing?.id ?? jobKey(kind, engineName);
      }

      if (hasRunningSetup(current)) {
        return enqueueSetup(kind, engineName, displayName);
      }

      return beginJob(kind, engineName, displayName, opts);
    },
    [beginJob, enqueueSetup, hasRunningSetup],
  );

  const dismissJob = useCallback(
    (key: string) => {
      clearTimer(key);
      started.current.delete(key);
      seenDownloading.current.delete(key);
      startedAtRef.current.delete(key);
      terminalRef.current.delete(key);
      setJobs((prev) => {
        const job = prev[key];
        if (job?.phase === "queued") {
          const nextQueue = queueRef.current.filter(
            (q) => q.engineName !== job.engineName,
          );
          queueRef.current = nextQueue;
          setQueue(nextQueue);
          const updated = { ...prev };
          delete updated[key];
          nextQueue.forEach((item, i) => {
            for (const [k, j] of Object.entries(updated)) {
              if (j.engineName === item.engineName && j.phase === "queued") {
                updated[k] = {
                  ...j,
                  queuePosition: i + 1,
                  message: i === 0 ? "Next in queue" : `Queued (#${i + 1})`,
                };
              }
            }
          });
          return updated;
        }
        const next = { ...prev };
        delete next[key];
        return next;
      });
    },
    [clearTimer],
  );
  dismissJobRef.current = dismissJob;

  const cancelJob = useCallback(
    async (kind: EngineJobKind, engineName: string) => {
      const queued = queueRef.current.find((q) => q.engineName === engineName);
      if (queued) {
        dismissJob(jobKey(queued.kind, engineName));
        return;
      }

      const key = jobKey(kind, engineName);
      // Mark terminal immediately so in-flight polls cannot report "done".
      clearTimer(key);
      terminalRef.current.add(key);
      if (kind === "download") {
        try {
          await client.cancelDownload(engineName);
        } catch (e) {
          finish(key, "error", {
            error: e instanceof Error ? e.message : String(e),
            message: "Failed",
          });
          return;
        }
      }
      if (kind === "download" || kind === "install") {
        finish(key, "error", {
          error: "Download cancelled",
          message: "Cancelled",
        });
      }
    },
    [clearTimer, client, dismissJob, finish],
  );

  const removeFromQueue = useCallback(
    (engineName: string) => {
      const item = queueRef.current.find((q) => q.engineName === engineName);
      if (!item) return;
      dismissJob(jobKey(item.kind, engineName));
    },
    [dismissJob],
  );

  const adoptDownload = useCallback(
    (engineName: string, displayName: string) => {
      const key = jobKey("download", engineName);
      if (timers.current.has(key)) return;
      if (jobsRef.current[key]?.phase === "running") return;
      terminalRef.current.delete(key);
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
            queuePosition: null,
          },
        };
      });
      void poll(key, "download", engineName);
    },
    [poll],
  );

  const jobForEngine = useCallback(
    (engineName: string) => {
      const forEngine = Object.values(jobs).filter(
        (j) => j.engineName === engineName,
      );
      return (
        forEngine.find((j) => j.phase === "running") ??
        forEngine.find((j) => j.phase === "queued") ??
        forEngine.find((j) => j.phase === "error") ??
        forEngine.find((j) => j.kind === "download" && j.phase === "done") ??
        forEngine.find((j) => j.phase === "done") ??
        null
      );
    },
    [jobs],
  );

  const runningJobs = Object.values(jobs).filter((j) => j.phase === "running");
  const queuedJobs = Object.values(jobs)
    .filter((j) => j.phase === "queued")
    .sort((a, b) => (a.queuePosition ?? 0) - (b.queuePosition ?? 0));
  /** Install/download only — deletes must not appear in Downloads UI / badge. */
  const downloadRunningJobs = runningJobs.filter((j) => isSetupKind(j.kind));
  const downloadQueuedJobs = queuedJobs.filter((j) => isSetupKind(j.kind));
  const recentDone = Object.values(jobs).filter((j) => j.phase === "done");
  const recentError = Object.values(jobs).filter((j) => j.phase === "error");
  const activeDownload =
    downloadRunningJobs.find((j) => isSetupKind(j.kind)) ?? null;

  useEffect(() => {
    return () => {
      for (const t of timers.current.values()) window.clearTimeout(t);
      timers.current.clear();
    };
  }, []);

  return {
    jobs,
    queue,
    runningJobs,
    queuedJobs,
    downloadRunningJobs,
    downloadQueuedJobs,
    recentDone,
    recentError,
    activeDownload,
    startJob,
    cancelJob,
    dismissJob,
    removeFromQueue,
    adoptDownload,
    jobForEngine,
  };
}

export type EngineJobsApi = ReturnType<typeof useEngineJobs>;
