import { useEffect, useState } from "react";
import {
  ArrowsClockwise,
  CircleNotch,
  GearSix,
  Info,
  Tray,
  X,
} from "@phosphor-icons/react";
import { getVersion } from "@tauri-apps/api/app";
import { Button } from "@/components/ui/button";
import { ModalShell } from "@/components/ui/modal-shell";
import { dictation } from "@/lib/dictation";
import { type DictationPrefs } from "@/lib/dictationPrefs";
import { checkForAppUpdate } from "@/lib/updater";
import { cn } from "@/lib/utils";

type SettingsSection = "general" | "about";

interface SettingsModalProps {
  open: boolean;
  onClose: () => void;
}

export function SettingsModal({ open, onClose }: SettingsModalProps) {
  const [section, setSection] = useState<SettingsSection>("general");
  const [version, setVersion] = useState<string | null>(null);
  const [updateMsg, setUpdateMsg] = useState<string | null>(null);
  const [updateBusy, setUpdateBusy] = useState(false);
  const [prefs, setPrefs] = useState<DictationPrefs>(() =>
    dictation.getPrefs(),
  );
  const [saveMsg, setSaveMsg] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    setPrefs(dictation.getPrefs());
    setSection("general");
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
  }, [open]);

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

  return (
    <ModalShell open={open} onClose={onClose} labelledBy="settings-title">
      <div className="panel relative flex h-[min(520px,88vh)] w-full max-w-2xl flex-col overflow-hidden p-0">
        <div className="flex items-start justify-between gap-3 border-b border-[var(--color-border)] px-6 py-5">
          <div>
            <div className="mb-1.5 inline-flex items-center gap-1.5 rounded-full border border-[var(--color-border)] bg-[var(--color-accent-soft)] px-2.5 py-0.5 text-[10px] font-semibold uppercase tracking-[0.14em] text-[var(--color-accent)]">
              <GearSix size={11} weight="bold" />
              App
            </div>
            <h2
              id="settings-title"
              className="font-[family-name:var(--font-display)] text-[22px] font-semibold tracking-tight text-[var(--color-fg)]"
            >
              Settings
            </h2>
            <p className="mt-1 text-[13px] leading-relaxed text-[var(--color-muted)]">
              Window behavior, updates, and app info.
              {saveMsg ? (
                <span className="ml-2 text-[var(--color-success)]">{saveMsg}</span>
              ) : null}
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

        <div className="grid min-h-0 flex-1 grid-cols-[180px_minmax(0,1fr)]">
          <aside className="border-r border-[var(--color-border)] bg-[var(--color-inset)]/60 p-3">
            <p className="mb-2 px-2.5 text-[10px] font-medium uppercase tracking-[0.12em] text-[var(--color-faint)]">
              Sections
            </p>
            <nav className="space-y-0.5">
              {(
                [
                  { id: "general" as const, label: "General", icon: Tray },
                  { id: "about" as const, label: "About", icon: Info },
                ] as const
              ).map((item) => {
                const Icon = item.icon;
                const active = section === item.id;
                return (
                  <button
                    key={item.id}
                    type="button"
                    onClick={() => setSection(item.id)}
                    className={cn(
                      "flex w-full items-center gap-2 rounded-[10px] px-2.5 py-2 text-left text-[13px] transition-colors",
                      active
                        ? "bg-[var(--color-accent-soft)] font-medium text-[var(--color-accent)]"
                        : "text-[var(--color-muted)] hover:bg-[var(--color-surface-2)] hover:text-[var(--color-fg)]",
                    )}
                  >
                    <Icon size={16} weight={active ? "fill" : "regular"} />
                    {item.label}
                  </button>
                );
              })}
            </nav>
          </aside>

          <div className="min-h-0 overflow-auto p-6">
            {section === "general" ? (
              <div className="space-y-5">
                <div>
                  <h3 className="text-[15px] font-semibold tracking-tight text-[var(--color-fg)]">
                    Window
                  </h3>
                  <p className="mt-1 text-[12px] leading-relaxed text-[var(--color-muted)]">
                    How Sonora behaves when you close the main window.
                    Dictation options live under{" "}
                    <span className="text-[var(--color-fg)]">Dictation → Settings</span>.
                  </p>
                </div>

                <div className="inset p-4">
                  <label className="flex items-center justify-between gap-3">
                    <div className="min-w-0">
                      <span className="block text-[13px] text-[var(--color-fg)]">
                        On close, keep running in tray
                      </span>
                      <span className="mt-0.5 block text-[11px] leading-relaxed text-[var(--color-muted)]">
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
              </div>
            ) : (
              <div className="space-y-5">
                <div>
                  <h3 className="text-[15px] font-semibold tracking-tight text-[var(--color-fg)]">
                    About
                  </h3>
                  <p className="mt-1 text-[12px] leading-relaxed text-[var(--color-muted)]">
                    Version details and updates for this install.
                  </p>
                </div>
                <div className="inset flex flex-col gap-5 p-5">
                  <div className="flex items-start gap-4">
                    <img
                      src="/logo.svg"
                      alt=""
                      width={48}
                      height={48}
                      className="h-12 w-12 shrink-0 rounded-full shadow-[0_0_0_1px_var(--color-border)]"
                      draggable={false}
                    />
                    <div className="min-w-0 flex-1">
                      <div className="flex flex-wrap items-baseline gap-x-2 gap-y-0.5">
                        <p className="text-[16px] font-semibold tracking-tight text-[var(--color-fg)]">
                          Sonora
                        </p>
                        <p className="font-mono text-[12px] tabular-nums text-[var(--color-muted)]">
                          {version ? `v${version}` : "…"}
                        </p>
                      </div>
                      <p className="mt-1 text-[12px] leading-relaxed text-[var(--color-muted)]">
                        Local voice studio — TTS, STT, custom voices, and global
                        dictation on your machine.
                      </p>
                    </div>
                  </div>
                  <div className="h-px bg-[var(--color-border)]" />
                  <div className="space-y-3">
                    <div>
                      <p className="text-[13px] font-medium text-[var(--color-fg)]">
                        Updates
                      </p>
                      <p className="mt-0.5 text-[11px] leading-relaxed text-[var(--color-muted)]">
                        Check GitHub for a newer build and install when ready.
                      </p>
                    </div>
                    {updateMsg ? (
                      <p className="rounded-[10px] border border-[var(--color-border)] bg-[var(--color-surface)] px-3 py-2 text-[12px] leading-relaxed text-[var(--color-muted)]">
                        {updateMsg}
                      </p>
                    ) : null}
                    <Button
                      variant="secondary"
                      size="sm"
                      className={cn(updateBusy && "[&_svg]:animate-spin")}
                      icon={updateBusy ? CircleNotch : ArrowsClockwise}
                      disabled={updateBusy}
                      onClick={() => void runUpdateCheck()}
                    >
                      {updateBusy ? "Checking…" : "Check for updates"}
                    </Button>
                  </div>
                </div>
              </div>
            )}
          </div>
        </div>
      </div>
    </ModalShell>
  );
}
