import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { BootScreen } from "@/components/BootScreen";
import { OnboardingFlow } from "@/components/OnboardingFlow";
import { TitleBar } from "@/components/TitleBar";
import {
  SetupWizard,
  type SetupIntroMode,
} from "@/components/SetupWizard";
import { StudioShell } from "@/components/StudioShell";
import { UpdateChecker } from "@/components/UpdateChecker";
import { api, type SetupEvent } from "@/lib/api";
import { createBackend } from "@/lib/backend";
import { dictation } from "@/lib/dictation";
import {
  isOnboardingComplete,
  isOnboardingForced,
  markOnboardingComplete,
  shouldShowOnboarding,
} from "@/lib/onboardingPrefs";
import {
  readNavCollapsed,
  writeNavCollapsed,
} from "@/lib/studioLayoutPrefs";

type Phase = "boot" | "setup" | "starting" | "onboarding" | "ready" | "error";

/** Matches studio chrome: floating rounded stage under the title bar. */
function AppStage({ children }: { children: ReactNode }) {
  return (
    <div className="min-h-0 flex-1 p-3 pt-3">
      <div className="app-stage relative h-full min-h-0 overflow-hidden rounded-[var(--radius-xl)] border border-[var(--color-border)] bg-[var(--color-surface)]">
        {children}
      </div>
    </div>
  );
}

export default function App() {
  const [phase, setPhase] = useState<Phase>("boot");
  const [backendUrl, setBackendUrl] = useState("http://127.0.0.1:8880");
  const [running, setRunning] = useState(false);
  const [awaitingStart, setAwaitingStart] = useState(false);
  const [introMode, setIntroMode] = useState<SetupIntroMode>("first");
  const [percent, setPercent] = useState(0);
  const [setupPhase, setSetupPhase] = useState("start");
  const [message, setMessage] = useState("");
  const [log, setLog] = useState<string[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [envOnlyReady, setEnvOnlyReady] = useState(false);
  const [elapsedSec, setElapsedSec] = useState(0);
  const [launchReady, setLaunchReady] = useState(false);
  const [offline, setOffline] = useState(false);
  const [navCollapsed, setNavCollapsed] = useState(() => readNavCollapsed());
  const [downloadChrome, setDownloadChrome] = useState({
    count: 0,
    active: false,
  });
  const openDownloadsRef = useRef<(() => void) | null>(null);
  const lastLogRef = useRef<string>("");
  const setupStartedRef = useRef(false);
  const runningRef = useRef(false);
  const pendingResetRef = useRef(false);
  /** After a successful setup run, always offer onboarding if not finished. */
  const justFinishedSetupRef = useRef(false);

  const handleDownloadsChromeChange = useCallback(
    (state: { count: number; active: boolean; open: () => void }) => {
      openDownloadsRef.current = state.open;
      setDownloadChrome((prev) =>
        prev.count === state.count && prev.active === state.active
          ? prev
          : { count: state.count, active: state.active },
      );
    },
    [],
  );

  const pushLog = useCallback((line: string) => {
    if (line === lastLogRef.current) return;
    lastLogRef.current = line;
    setLog((prev) => [...prev.slice(-500), line]);
  }, []);

  const resolvePostBackendPhase = useCallback(
    async (url: string) => {
      try {
        const client = createBackend(url);
        const [tts, asr] = await Promise.all([
          client.listEngines(),
          client.listAsrEngines(),
        ]);
        const hasTtsModel = tts.engines.some(
          (e) => e.downloaded && !e.partial,
        );
        const hasSttModel = asr.engines.some(
          (e) => e.downloaded && !e.partial,
        );
        const afterSetup = justFinishedSetupRef.current;
        justFinishedSetupRef.current = false;

        const show =
          isOnboardingForced() ||
          afterSetup ||
          shouldShowOnboarding({ hasTtsModel, hasSttModel });

        if (show) {
          setPhase("onboarding");
          return;
        }

        if (!isOnboardingComplete()) {
          // Existing install with models — don't nag again.
          markOnboardingComplete();
        }
        setPhase("ready");
      } catch {
        justFinishedSetupRef.current = false;
        if (isOnboardingForced()) {
          setPhase("onboarding");
          return;
        }
        // If catalog probe fails, prefer studio over blocking onboarding.
        if (!isOnboardingComplete()) markOnboardingComplete();
        setPhase("ready");
      }
    },
    [],
  );

  const enterStudio = useCallback(async () => {
    setPhase("starting");
    setError(null);
    setOffline(false);
    setAwaitingStart(false);
    try {
      const port = await api.startBackend();
      const url = `http://127.0.0.1:${port}`;
      setBackendUrl(url);
      await resolvePostBackendPhase(url);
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
          setAwaitingStart(true);
        }
      } catch {
        setLaunchReady(false);
        setupStartedRef.current = false;
        setAwaitingStart(true);
      }
    }
  }, [pushLog, resolvePostBackendPhase]);

  const startSetup = useCallback(
    async (opts?: { reset?: boolean }) => {
      if (runningRef.current) return;
      runningRef.current = true;
      setupStartedRef.current = true;
      setAwaitingStart(false);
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
        setMessage("Setup complete — continuing…");
        setEnvOnlyReady(false);
        setLaunchReady(true);
        justFinishedSetupRef.current = true;
        await enterStudio();
      } catch (e) {
        const msg = e instanceof Error ? e.message : String(e);
        // Keep a specific NDJSON error (e.g. model download) instead of
        // the generic Rust "setup failed: exit code: 1".
        setError((prev) => {
          if (prev && !/^setup (failed|exited)/i.test(prev)) return prev;
          if (/WinError 1314|symlink/i.test(msg)) {
            return "Model download hit a Windows file-link issue. Tap Try again.";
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

      // Broken / half-finished install → wipe when the user starts.
      if (status.needsReset || status.resumeMode === "repair") {
        pendingResetRef.current = true;
        setIntroMode("repair");
      } else if (status.envReady) {
        setIntroMode("continue");
      } else {
        setIntroMode("first");
      }
      setAwaitingStart(true);
      setPhase("setup");
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
      setPhase("setup");
      setAwaitingStart(false);
    }
  }, [enterStudio]);

  useEffect(() => {
    void boot();
  }, [boot]);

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

  const handleStart = useCallback(() => {
    void startSetup({ reset: false });
  }, [startSetup]);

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

  useEffect(() => {
    if (phase !== "ready" && phase !== "onboarding") return;
    dictation.setBackendUrl(backendUrl);
    void dictation.init();
    return () => {
      void dictation.dispose();
    };
  }, [phase, backendUrl]);

  const setNavCollapsedPersist = useCallback((collapsed: boolean) => {
    setNavCollapsed(collapsed);
    writeNavCollapsed(collapsed);
  }, []);

  return (
    <div className="flex h-full flex-col bg-[var(--color-bg)]">
      <TitleBar
        showSidebarButton={phase === "ready" && navCollapsed}
        onShowSidebar={() => setNavCollapsedPersist(false)}
        showDownloadsButton={phase === "ready"}
        downloadCount={downloadChrome.count}
        downloadActive={downloadChrome.active}
        onOpenDownloads={() => openDownloadsRef.current?.()}
      />
      <UpdateChecker />

      {phase === "boot" || phase === "starting" ? (
        <AppStage>
          <BootScreen tone={phase === "starting" ? "starting" : "checking"} />
        </AppStage>
      ) : null}

      {phase === "setup" || (phase === "error" && !running) ? (
        <AppStage>
          <SetupWizard
            running={running}
            awaitingStart={awaitingStart && !running}
            introMode={introMode}
            percent={percent}
            phase={setupPhase}
            message={message}
            log={log}
            error={error}
            elapsedSec={elapsedSec}
            continueSetup={envOnlyReady}
            launchFailed={launchReady && Boolean(error)}
            offline={offline}
            onStart={handleStart}
            onRetry={handleRetry}
            onStartFresh={handleStartFresh}
          />
        </AppStage>
      ) : null}

      {phase === "onboarding" ? (
        <AppStage>
          <OnboardingFlow
            backendUrl={backendUrl}
            onComplete={() => setPhase("ready")}
          />
        </AppStage>
      ) : null}

      {phase === "ready" ? (
        <div className="min-h-0 flex-1">
          <StudioShell
            backendUrl={backendUrl}
            navCollapsed={navCollapsed}
            onNavCollapsedChange={setNavCollapsedPersist}
            onDownloadsChromeChange={handleDownloadsChromeChange}
          />
        </div>
      ) : null}
    </div>
  );
}
