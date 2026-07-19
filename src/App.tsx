import { useCallback, useEffect, useRef, useState } from "react";
import { BootScreen } from "@/components/BootScreen";
import { TitleBar } from "@/components/TitleBar";
import { SetupWizard } from "@/components/SetupWizard";
import { StudioShell } from "@/components/StudioShell";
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
  const lastLogRef = useRef<string>("");

  const pushLog = useCallback((line: string) => {
    if (line === lastLogRef.current) return;
    lastLogRef.current = line;
    setLog((prev) => [...prev.slice(-400), line]);
  }, []);

  const enterStudio = useCallback(async () => {
    setPhase("starting");
    setError(null);
    try {
      const port = await api.startBackend();
      setBackendUrl(`http://127.0.0.1:${port}`);
      setPhase("ready");
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
      setPhase("setup");
    }
  }, []);

  const boot = useCallback(async () => {
    try {
      const status = await api.status();
      setBackendUrl(status.backendUrl);
      // Phase-1 left .desktop-env-ready; full ready is .desktop-ready.
      setEnvOnlyReady(Boolean(status.envReady) && !status.ready);
      if (!status.ready) {
        setPhase("setup");
        return;
      }
      await enterStudio();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
      setPhase("setup");
    }
  }, [enterStudio]);

  useEffect(() => {
    void boot();
  }, [boot]);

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
          setError(ev.message ?? "Setup failed");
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

  const startSetup = useCallback(async () => {
    setRunning(true);
    setError(null);
    setPercent(1);
    setMessage("Starting...");
    setLog([]);
    lastLogRef.current = "";
    try {
      await api.runSetup();
      setPercent(100);
      setSetupPhase("done");
      setMessage("Setup complete — starting studio…");
      setEnvOnlyReady(false);
      await enterStudio();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
      setPhase("setup");
    } finally {
      setRunning(false);
    }
  }, [enterStudio]);

  return (
    <div className="flex h-full flex-col">
      <TitleBar />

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
            continueSetup={envOnlyReady}
            onStart={() => void startSetup()}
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
