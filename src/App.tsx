import { useCallback, useEffect, useRef, useState } from "react";
import { BootScreen } from "@/components/BootScreen";
import { TitleBar } from "@/components/TitleBar";
import { SetupWizard } from "@/components/SetupWizard";
import { StudioShell } from "@/components/StudioShell";
import { UpdateChecker } from "@/components/UpdateChecker";
import { api, type SetupEvent } from "@/lib/api";

type Phase = "boot" | "setup" | "starting" | "ready" | "error";

export default function App() {
  const [phase, setPhase] = useState<Phase>("boot");
  const [backendUrl, setBackendUrl] = useState("http://127.0.0.1:8880");
  const [running, setRunning] = useState(false);
  const [percent, setPercent] = useState(0);
  const [setupPhase, setSetupPhase] = useState("start");
  const [message, setMessage] = useState("");
  const [log, setLog] = useState<string[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [envOnlyReady, setEnvOnlyReady] = useState(false);
  const [elapsedSec, setElapsedSec] = useState(0);
  const [launchReady, setLaunchReady] = useState(false);
  const [offline, setOffline] = useState(false);
  const lastLogRef = useRef<string>("");
  const setupStartedRef = useRef(false);
  const runningRef = useRef(false);
  const pendingResetRef = useRef(false);

  const pushLog = useCallback((line: string) => {
    if (line === lastLogRef.current) return;
    lastLogRef.current = line;
    setLog((prev) => [...prev.slice(-500), line]);
  }, []);

  const enterStudio = useCallback(async () => {
    setPhase("starting");
    setError(null);
    setOffline(false);
    try {
      const port = await api.startBackend();
      setBackendUrl(`http://127.0.0.1:${port}`);
      setPhase("ready");
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      setError(msg);
      pushLog(msg);
      setPhase("setup");
      // Setup may already be done — don't auto-rerun the installer.
      try {
        const status = await api.status();
        if (status.ready) {
          setLaunchReady(true);
          setupStartedRef.current = true;
        } else {
          setLaunchReady(false);
          setupStartedRef.current = false;
        }
      } catch {
        setLaunchReady(false);
        setupStartedRef.current = false;
      }
    }
  }, [pushLog]);

  const startSetup = useCallback(
    async (opts?: { reset?: boolean }) => {
      if (runningRef.current) return;
      runningRef.current = true;
      setupStartedRef.current = true;
      const reset = Boolean(opts?.reset || pendingResetRef.current);
      pendingResetRef.current = false;

      setRunning(true);
      setError(null);
      setOffline(false);
      setPhase("setup");
      setPercent(1);
      setSetupPhase("start");
      setMessage("Checking internet connection…");
      setElapsedSec(0);
      setLog([]);
      lastLogRef.current = "";

      try {
        const online = await api.checkOnline();
        if (!online) {
          const msg =
            "No internet connection. Connect to Wi‑Fi or Ethernet, then try again.";
          setOffline(true);
          setError(msg);
          pushLog(msg);
          setMessage("Waiting for internet…");
          setPercent(0);
          return;
        }

        setMessage(
          reset
            ? "Clearing incomplete setup…"
            : envOnlyReady
              ? "Continuing setup…"
              : "Setting up…",
        );
        pushLog("Internet OK — starting setup.");

        await api.runSetup(reset);
        setPercent(100);
        setSetupPhase("done");
        setMessage("Setup complete — opening studio…");
        setEnvOnlyReady(false);
        setLaunchReady(true);
        await enterStudio();
      } catch (e) {
        const msg = e instanceof Error ? e.message : String(e);
        // Keep a specific NDJSON error (e.g. model download) instead of
        // the generic Rust "setup failed: exit code: 1".
        setError((prev) => {
          if (prev && !/^setup (failed|exited)/i.test(prev)) return prev;
          if (/WinError 1314|symlink/i.test(msg)) {
            return "Model download hit a Windows file-link limit. Tap Try again.";
          }
          return msg;
        });
        pushLog(msg);
        setPhase("setup");
        setupStartedRef.current = true;
      } finally {
        runningRef.current = false;
        setRunning(false);
      }
    },
    [enterStudio, envOnlyReady, pushLog],
  );

  const boot = useCallback(async () => {
    try {
      const status = await api.status();
      setBackendUrl(status.backendUrl);
      setEnvOnlyReady(Boolean(status.envReady) && !status.ready);

      if (status.ready) {
        await enterStudio();
        return;
      }

      setPhase("setup");
      // Broken / half-finished install → wipe then continue automatically.
      if (status.needsReset || status.resumeMode === "repair") {
        pendingResetRef.current = true;
        setMessage("Previous setup was interrupted — starting fresh…");
        pushLog("Incomplete install detected; resetting before setup.");
      } else if (status.envReady) {
        setMessage("Continuing where we left off…");
      } else {
        setMessage("Preparing first-time setup…");
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
      setPhase("setup");
    }
  }, [enterStudio, pushLog]);

  useEffect(() => {
    void boot();
  }, [boot]);

  // Auto-start setup once we land on the setup screen (no Start button).
  useEffect(() => {
    if (phase !== "setup") return;
    if (runningRef.current || setupStartedRef.current) return;
    if (error) return;
    const t = window.setTimeout(() => {
      void startSetup();
    }, 350);
    return () => window.clearTimeout(t);
  }, [phase, error, startSetup]);

  useEffect(() => {
    if (!running) return;
    const started = Date.now();
    const id = window.setInterval(() => {
      setElapsedSec(Math.floor((Date.now() - started) / 1000));
    }, 1000);
    return () => window.clearInterval(id);
  }, [running]);

  useEffect(() => {
    let active = true;
    let unlisten: (() => void) | undefined;
    void api
      .onSetupProgress((ev: SetupEvent) => {
        if (!active) return;
        if (ev.percent != null) setPercent(ev.percent);
        if (ev.phase) setSetupPhase(ev.phase);
        if (ev.message) {
          setMessage(ev.message);
          pushLog(ev.message);
        }
        if (ev.type === "error") {
          const msg = ev.message ?? "Setup failed";
          if (/no internet|offline/i.test(msg)) setOffline(true);
          setError(msg);
          runningRef.current = false;
          setRunning(false);
        }
        if (ev.type === "done") {
          setPercent(100);
          setSetupPhase("done");
          setMessage("Setup complete");
        }
      })
      .then((fn) => {
        if (!active) {
          fn();
          return;
        }
        unlisten = fn;
      });
    return () => {
      active = false;
      unlisten?.();
    };
  }, [pushLog]);

  const handleRetry = useCallback(() => {
    setError(null);
    setOffline(false);
    if (launchReady) {
      void enterStudio();
      return;
    }
    setupStartedRef.current = false;
    void startSetup({ reset: false });
  }, [enterStudio, launchReady, startSetup]);

  const handleStartFresh = useCallback(() => {
    setupStartedRef.current = false;
    setLaunchReady(false);
    setOffline(false);
    setError(null);
    void startSetup({ reset: true });
  }, [startSetup]);

  return (
    <div className="flex h-full flex-col">
      <TitleBar />
      <UpdateChecker />

      {phase === "boot" || phase === "starting" ? (
        <BootScreen tone={phase === "starting" ? "starting" : "checking"} />
      ) : null}

      {phase === "setup" || (phase === "error" && !running) ? (
        <div className="min-h-0 flex-1">
          <SetupWizard
            running={running}
            percent={percent}
            phase={setupPhase}
            message={message}
            log={log}
            error={error}
            elapsedSec={elapsedSec}
            continueSetup={envOnlyReady}
            launchFailed={launchReady && Boolean(error)}
            offline={offline}
            onRetry={handleRetry}
            onStartFresh={handleStartFresh}
          />
        </div>
      ) : null}

      {phase === "ready" ? (
        <div className="min-h-0 flex-1">
          <StudioShell backendUrl={backendUrl} />
        </div>
      ) : null}
    </div>
  );
}
