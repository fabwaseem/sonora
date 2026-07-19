import { useState } from "react";
import {
  CheckCircle,
  CircleNotch,
  Copy,
  DownloadSimple,
  Sparkle,
} from "@phosphor-icons/react";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";

const STEPS = [
  { id: "hostpy", label: "Host Python" },
  { id: "uv", label: "Install uv" },
  { id: "python", label: "Managed 3.12" },
  { id: "venv", label: "App venv" },
  { id: "torch", label: "PyTorch" },
  { id: "deps", label: "Backend deps" },
  { id: "kokoro", label: "Kokoro runtime" },
  { id: "model", label: "Kokoro model" },
] as const;

interface SetupWizardProps {
  running: boolean;
  percent: number;
  phase: string;
  message: string;
  log: string[];
  error: string | null;
  onStart: () => void;
  /** True when phase-1 env exists but full marker (model) is still missing. */
  continueSetup?: boolean;
}

export function SetupWizard({
  running,
  percent,
  phase,
  message,
  log,
  error,
  onStart,
  continueSetup = false,
}: SetupWizardProps) {
  const [copied, setCopied] = useState(false);
  const mappedPhase = phase === "ui" ? "deps" : phase;
  const activeIdx = Math.max(
    0,
    STEPS.findIndex((s) => s.id === mappedPhase),
  );

  const copyLogs = async () => {
    const text = log.join("\n");
    if (!text.trim()) return;
    try {
      await navigator.clipboard.writeText(text);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1600);
    } catch {
      const ta = document.createElement("textarea");
      ta.value = text;
      ta.style.position = "fixed";
      ta.style.left = "-9999px";
      document.body.appendChild(ta);
      ta.select();
      document.execCommand("copy");
      document.body.removeChild(ta);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1600);
    }
  };

  return (
    <div className="flex h-full flex-col gap-4 p-5 pt-2">
      <div className="panel flex flex-1 flex-col overflow-hidden p-6">
        <div className="mb-6 max-w-xl">
          <div className="mb-2 inline-flex items-center gap-1.5 rounded-full border border-[var(--color-border)] bg-[var(--color-accent-soft)] px-2.5 py-1 text-[10px] font-semibold uppercase tracking-[0.14em] text-[var(--color-accent)]">
            <Sparkle size={12} weight="fill" />
            {continueSetup ? "Almost there" : "First run"}
          </div>
          <h1 className="font-[family-name:var(--font-display)] text-[28px] font-semibold leading-tight tracking-tight text-[var(--color-fg)]">
            {continueSetup
              ? "Finish setup — download Kokoro"
              : "Set up your local studio"}
          </h1>
          <p className="mt-2 text-[13px] leading-relaxed text-[var(--color-muted)]">
            {continueSetup ? (
              <>
                Your Python environment is ready. Next we download{" "}
                <span className="text-[var(--color-fg)]">Kokoro-82M</span> (~350
                MB), then open the native studio UI — no separate web frontend.
              </>
            ) : (
              <>
                Installs a private{" "}
                <span className="text-[var(--color-fg)]">uv</span>-managed{" "}
                <span className="text-[var(--color-fg)]">Python 3.12</span>{" "}
                environment, backend packages, and the smallest default engine —{" "}
                <span className="text-[var(--color-fg)]">Kokoro-82M</span> (~350
                MB) — so you can generate right after setup. The Tauri app is the
                only UI.
              </>
            )}
          </p>
        </div>

        <div className="mb-5 grid gap-2 sm:grid-cols-4 lg:grid-cols-8">
          {STEPS.map((step, i) => {
            const done =
              percent >= 100 ||
              i < activeIdx ||
              (phase === "done" && percent === 100);
            const current = !done && step.id === mappedPhase;
            return (
              <div
                key={step.id}
                className={cn(
                  "inset flex items-center gap-2 px-2.5 py-2",
                  current && "border-[var(--color-accent)]/40",
                )}
              >
                {done ? (
                  <CheckCircle
                    size={14}
                    className="text-[var(--color-success)]"
                    weight="fill"
                  />
                ) : current && running ? (
                  <CircleNotch
                    size={14}
                    className="animate-spin text-[var(--color-accent)]"
                  />
                ) : (
                  <span className="h-2 w-2 rounded-full bg-[var(--color-faint)]" />
                )}
                <span className="truncate text-[11px] text-[var(--color-muted)]">
                  {step.label}
                </span>
              </div>
            );
          })}
        </div>

        <div className="mb-2 flex items-end justify-between gap-3">
          <div>
            <div className="text-[11px] uppercase tracking-[0.12em] text-[var(--color-faint)]">
              Progress
            </div>
            <div className="mt-1 text-[13px] text-[var(--color-fg)]">
              {message || "Ready when you are"}
            </div>
          </div>
          <div className="font-mono text-[12px] text-[var(--color-accent)]">
            {percent}%
          </div>
        </div>
        <div className="inset mb-4 h-2 overflow-hidden p-0">
          <div
            className="h-full rounded-[inherit] bg-[linear-gradient(90deg,var(--color-accent),var(--color-accent-2))] transition-[width] duration-300"
            style={{ width: `${Math.min(100, Math.max(0, percent))}%` }}
          />
        </div>

        <div className="mb-2 flex items-center justify-between gap-2">
          <div className="text-[11px] uppercase tracking-[0.12em] text-[var(--color-faint)]">
            Setup log
          </div>
          <Button
            variant="secondary"
            size="sm"
            icon={Copy}
            disabled={log.length === 0}
            onClick={() => void copyLogs()}
          >
            {copied ? "Copied" : "Copy logs"}
          </Button>
        </div>
        <div
          className="inset mb-4 min-h-0 flex-1 overflow-auto p-3 font-mono text-[11px] leading-relaxed text-[var(--color-muted)] select-text"
          style={{ userSelect: "text", WebkitUserSelect: "text" }}
        >
          {log.length === 0 ? (
            <span className="text-[var(--color-faint)]">
              Setup log will appear here…
            </span>
          ) : (
            <pre className="m-0 whitespace-pre-wrap break-all font-mono text-[11px] leading-relaxed">
              {log.join("\n")}
            </pre>
          )}
        </div>

        {error ? (
          <div className="mb-3 rounded-[10px] border border-[var(--color-danger)]/35 bg-[var(--color-danger)]/10 px-3 py-2 text-[12px] text-[var(--color-danger)] select-text">
            {error}
          </div>
        ) : null}

        <div className="flex items-center justify-between gap-3">
          <p className="text-[11px] text-[var(--color-faint)]">
            Needs network. App Python is always uv-managed 3.12.
          </p>
          <Button
            size="lg"
            onClick={onStart}
            disabled={running}
            icon={running ? CircleNotch : DownloadSimple}
            className={running ? "[&_svg]:animate-spin" : undefined}
          >
            {running
              ? "Setting up…"
              : error
                ? "Retry setup"
                : continueSetup
                  ? "Continue setup"
                  : "Start setup"}
          </Button>
        </div>
      </div>
    </div>
  );
}
