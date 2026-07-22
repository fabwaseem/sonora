import { useEffect, useState } from "react";
import {
  ArrowsClockwise,
  CircleNotch,
  Info,
  PlugsConnected,
  Tray,
} from "@phosphor-icons/react";
import { getVersion } from "@tauri-apps/api/app";
import { AnimatePresence } from "motion/react";
import { ApiSettingsPanel } from "@/components/ApiSettingsPanel";
import { Button } from "@/components/ui/button";
import { StudioFade } from "@/components/ui/studio-fade";
import { dictation } from "@/lib/dictation";
import { type DictationPrefs } from "@/lib/dictationPrefs";
import { checkForAppUpdate } from "@/lib/updater";
import { cn } from "@/lib/utils";

type Tab = "general" | "api" | "about";

const TABS: { id: Tab; label: string; icon: typeof Tray }[] = [
  { id: "general", label: "General", icon: Tray },
  { id: "api", label: "API", icon: PlugsConnected },
  { id: "about", label: "About", icon: Info },
];

interface SettingsScreenProps {
  backendUrl: string;
}

export function SettingsScreen({ backendUrl }: SettingsScreenProps) {
  const [tab, setTab] = useState<Tab>("general");
  const [version, setVersion] = useState<string | null>(null);
  const [updateMsg, setUpdateMsg] = useState<string | null>(null);
  const [updateBusy, setUpdateBusy] = useState(false);
  const [prefs, setPrefs] = useState<DictationPrefs>(() =>
    dictation.getPrefs(),
  );
  const [saveMsg, setSaveMsg] = useState<string | null>(null);

  useEffect(() => {
    setPrefs(dictation.getPrefs());
    let cancelled = false;
    void (async () => {
      try {
        const v = await getVersion();
        if (!cancelled) setVersion(v);
      } catch {
        if (!cancelled) setVersion("2.0.0");
      }
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  const patch = (partial: Partial<DictationPrefs>) => {
    const next = { ...prefs, ...partial };
    setPrefs(next);
    dictation.updatePrefs(next);
    setSaveMsg("Saved");
    window.setTimeout(() => setSaveMsg(null), 1200);
  };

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

  const activeIdx = TABS.findIndex((t) => t.id === tab);
  const subtitle =
    tab === "api"
      ? "Local HTTP API for apps, scripts, and AI agents."
      : tab === "about"
        ? "Version details and updates."
        : "Window behavior and app preferences.";

  return (
    <StudioFade
      id="settings"
      className="flex min-h-0 min-w-0 flex-1 flex-col rounded-[var(--radius-xl)] bg-[var(--color-surface)]"
    >
      <header className="flex flex-wrap items-center justify-between gap-3 px-5 pt-4 pb-3">
        <div>
          <h1 className="text-[18px] font-semibold tracking-tight text-[var(--color-fg)]">
            Settings
          </h1>
          <p className="mt-0.5 text-[12px] text-[var(--color-muted)]">
            {subtitle}
            {saveMsg ? (
              <span className="ml-2 text-[var(--color-success)]">{saveMsg}</span>
            ) : null}
          </p>
        </div>
      </header>

      <div className="px-5 pb-3">
        <div
          role="tablist"
          className="relative flex w-full flex-row items-stretch rounded-[12px] bg-[var(--color-inset)] p-1"
        >
          <div
            aria-hidden
            className="pointer-events-none absolute top-1 bottom-1 rounded-[9px] bg-[var(--color-surface)] shadow-[0_1px_2px_rgba(0,0,0,0.12)] transition-[left] duration-200 ease-out"
            style={{
              left: `calc(0.25rem + ${activeIdx} * ((100% - 0.5rem) / 3))`,
              width: "calc((100% - 0.5rem) / 3)",
            }}
          />
          {TABS.map(({ id, label, icon: Icon }) => {
            const active = tab === id;
            return (
              <button
                key={id}
                type="button"
                role="tab"
                aria-selected={active}
                onClick={() => setTab(id)}
                className={cn(
                  "relative z-[1] flex min-w-0 flex-1 flex-row items-center justify-center gap-1.5 rounded-[9px] px-2 py-2 text-[12px] font-medium transition-colors",
                  active
                    ? "text-[var(--color-fg)]"
                    : "text-[var(--color-muted)] hover:text-[var(--color-fg)]",
                )}
              >
                <Icon size={14} weight={active ? "fill" : "regular"} />
                <span>{label}</span>
              </button>
            );
          })}
        </div>
      </div>

      <div className="min-h-0 flex-1 overflow-y-auto border-t border-[var(--color-border)] p-5">
        <AnimatePresence mode="wait" initial={false}>
          {tab === "general" ? (
            <StudioFade
              key="general"
              id="settings-general"
              className="flex flex-col gap-6"
            >
              <div>
                <h2 className="text-[15px] font-semibold tracking-tight text-[var(--color-fg)]">
                  Window
                </h2>
                <p className="mt-1 text-[12px] leading-relaxed text-[var(--color-muted)]">
                  How Sonora behaves when you close the main window. Dictation
                  options live under Dictation → Settings.
                </p>
              </div>

              <div className="overflow-hidden rounded-[16px] border border-[var(--color-border)] bg-[var(--color-inset)]">
                <label className="flex cursor-pointer items-center justify-between gap-4 px-4 py-4 transition-colors hover:bg-[var(--color-surface-2)]/40">
                  <div className="min-w-0">
                    <span className="block text-[13px] font-medium text-[var(--color-fg)]">
                      Keep running in tray on close
                    </span>
                    <span className="mt-1 block text-[12px] leading-relaxed text-[var(--color-muted)]">
                      Hide to the system tray instead of quitting. Global
                      dictation hotkey stays available.
                    </span>
                  </div>
                  <button
                    type="button"
                    role="switch"
                    aria-checked={prefs.closeToTray}
                    onClick={() => patch({ closeToTray: !prefs.closeToTray })}
                    className={cn(
                      "relative h-7 w-12 shrink-0 rounded-full border transition-colors",
                      prefs.closeToTray
                        ? "border-[var(--color-accent)]/50 bg-[var(--color-accent)]"
                        : "border-[var(--color-border)] bg-[var(--color-surface-2)]",
                    )}
                  >
                    <span
                      className={cn(
                        "absolute top-0.5 left-0.5 h-5 w-5 rounded-full bg-white shadow transition-transform",
                        prefs.closeToTray && "translate-x-5",
                      )}
                    />
                  </button>
                </label>
              </div>
            </StudioFade>
          ) : tab === "api" ? (
            <StudioFade key="api" id="settings-api">
              <ApiSettingsPanel backendUrl={backendUrl} />
            </StudioFade>
          ) : (
            <StudioFade
              key="about"
              id="settings-about"
              className="flex flex-col gap-6"
            >
              <div>
                <h2 className="text-[15px] font-semibold tracking-tight text-[var(--color-fg)]">
                  About
                </h2>
                <p className="mt-1 text-[12px] leading-relaxed text-[var(--color-muted)]">
                  Version details and updates for this install.
                </p>
              </div>

              <div className="overflow-hidden rounded-[16px] border border-[var(--color-border)] bg-[var(--color-inset)]">
                <div className="flex items-start gap-4 px-4 py-5">
                  <img
                    src="/logo.svg"
                    alt=""
                    width={52}
                    height={52}
                    className="h-[52px] w-[52px] shrink-0 rounded-full shadow-[0_0_0_1px_var(--color-border)]"
                    draggable={false}
                  />
                  <div className="min-w-0 flex-1 pt-0.5">
                    <div className="flex flex-wrap items-baseline gap-x-2 gap-y-0.5">
                      <p className="text-[17px] font-semibold tracking-tight text-[var(--color-fg)]">
                        Sonora
                      </p>
                      <p className="font-mono text-[12px] tabular-nums text-[var(--color-muted)]">
                        {version ? `v${version}` : "…"}
                      </p>
                    </div>
                    <p className="mt-1.5 text-[12px] leading-relaxed text-[var(--color-muted)]">
                      Local voice studio — TTS, STT, custom voices, and global
                      dictation on your machine.
                    </p>
                  </div>
                </div>

                <div className="border-t border-[var(--color-border)] px-4 py-4">
                  <div className="flex flex-wrap items-start justify-between gap-4">
                    <div className="min-w-0">
                      <p className="text-[13px] font-medium text-[var(--color-fg)]">
                        Updates
                      </p>
                      <p className="mt-0.5 text-[12px] leading-relaxed text-[var(--color-muted)]">
                        Check GitHub for a newer build and install when ready.
                      </p>
                      {updateMsg ? (
                        <p className="mt-3 rounded-[10px] border border-[var(--color-border)] bg-[var(--color-surface)] px-3 py-2 text-[12px] leading-relaxed text-[var(--color-muted)]">
                          {updateMsg}
                        </p>
                      ) : null}
                    </div>
                    <Button
                      variant="secondary"
                      size="sm"
                      className={cn(
                        "shrink-0",
                        updateBusy && "[&_svg]:animate-spin",
                      )}
                      icon={updateBusy ? CircleNotch : ArrowsClockwise}
                      disabled={updateBusy}
                      onClick={() => void runUpdateCheck()}
                    >
                      {updateBusy ? "Checking…" : "Check for updates"}
                    </Button>
                  </div>
                </div>
              </div>
            </StudioFade>
          )}
        </AnimatePresence>
      </div>
    </StudioFade>
  );
}
