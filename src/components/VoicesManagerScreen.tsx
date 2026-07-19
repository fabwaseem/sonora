import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import {
  ArrowsClockwise,
  DownloadSimple,
  MagnifyingGlass,
  Microphone,
  Pause,
  PencilSimple,
  Play,
  Plus,
  Trash,
  UploadSimple,
  Waveform,
  X,
} from "@phosphor-icons/react";
import { Button } from "@/components/ui/button";
import { ConfirmDialog } from "@/components/ConfirmDialog";
import { VoiceAvatar } from "@/components/VoiceAvatar";
import {
  blobToMonoWav,
  downloadBlob,
  formatClock,
  WavPlayer,
} from "@/lib/audio";
import {
  formatBytes,
  enginesForVoice,
  engineNeedsWeightDownload,
  isEngineCatalogVoice,
  isFileBackedVoice,
  isPlayableVoice,
  isUserVoice,
  voiceHasSampleAudio,
  voiceUsableByEngine,
  type BackendClient,
  type EngineInfo,
  type Voice,
} from "@/lib/backend";
import { cn } from "@/lib/utils";

type Tab = "all" | "library" | "engines" | "yours";

interface VoicesManagerScreenProps {
  client: BackendClient;
  voices: Voice[];
  engines: EngineInfo[];
  activeEngine: string | null;
  switchingTo: string | null;
  onRefresh: () => Promise<void>;
  /** Select voice and jump to TTS. Optionally switch engine first. */
  onUseVoice: (voiceId: string, switchToEngine?: string) => void | Promise<void>;
  onToast: (t: {
    title: string;
    body?: string;
    tone?: "info" | "success" | "error";
  }) => void;
}

export function VoicesManagerScreen({
  client,
  voices,
  engines,
  activeEngine,
  switchingTo,
  onRefresh,
  onUseVoice,
  onToast,
}: VoicesManagerScreenProps) {
  const [tab, setTab] = useState<Tab>("all");
  const [query, setQuery] = useState("");
  const [addOpen, setAddOpen] = useState(false);
  const [editTarget, setEditTarget] = useState<Voice | null>(null);
  const [useTarget, setUseTarget] = useState<Voice | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<Voice | null>(null);
  const [deleteBusy, setDeleteBusy] = useState(false);
  const [exportBusy, setExportBusy] = useState(false);
  const [playingId, setPlayingId] = useState<string | null>(null);
  const [previewBusyId, setPreviewBusyId] = useState<string | null>(null);
  const previewRef = useRef<WavPlayer | null>(null);

  const fileVoices = useMemo(
    () => voices.filter(isFileBackedVoice),
    [voices],
  );
  const engineVoices = useMemo(
    () => voices.filter(isEngineCatalogVoice),
    [voices],
  );
  const listedVoices = useMemo(() => {
    // All tab: anything with a playable sample (clone library + engine clips + uploads).
    const playable = voices.filter(isPlayableVoice);
    const ids = new Set(playable.map((v) => v.id));
    // Also surface engine catalog entries that still need samples generated.
    for (const v of engineVoices) {
      if (!ids.has(v.id)) playable.push(v);
    }
    return playable;
  }, [voices, engineVoices]);

  const libraryCount = useMemo(
    () => fileVoices.filter((v) => v.source === "builtin").length,
    [fileVoices],
  );
  const yoursCount = useMemo(
    () => fileVoices.filter(isUserVoice).length,
    [fileVoices],
  );
  const enginesCount = engineVoices.length;

  const filtered = useMemo(() => {
    let list = listedVoices;
    if (tab === "library") {
      list = fileVoices.filter((v) => v.source === "builtin");
    } else if (tab === "engines") {
      list = engineVoices;
    } else if (tab === "yours") {
      list = fileVoices.filter(isUserVoice);
    }
    const q = query.trim().toLowerCase();
    if (q) {
      list = list.filter(
        (v) =>
          v.name.toLowerCase().includes(q) ||
          v.id.toLowerCase().includes(q) ||
          (v.language ?? "").toLowerCase().includes(q) ||
          (v.engine ?? "").toLowerCase().includes(q),
      );
    }
    return [...list].sort((a, b) => {
      if (isUserVoice(a) !== isUserVoice(b)) return isUserVoice(a) ? -1 : 1;
      if (isEngineCatalogVoice(a) !== isEngineCatalogVoice(b)) {
        return isEngineCatalogVoice(a) ? 1 : -1;
      }
      return a.name.localeCompare(b.name);
    });
  }, [listedVoices, fileVoices, engineVoices, tab, query]);

  const activeEngineInfo =
    engines.find((e) => e.name === activeEngine) ?? null;

  const requestUse = (voice: Voice) => {
    const ok = voiceUsableByEngine(
      voice,
      activeEngine,
      activeEngineInfo?.supports_voice_cloning ?? false,
    );
    if (ok) {
      void onUseVoice(voice.id);
      return;
    }
    setUseTarget(voice);
  };

  useEffect(() => {
    return () => {
      previewRef.current?.dispose();
      previewRef.current = null;
    };
  }, []);

  const stopPreview = useCallback(() => {
    previewRef.current?.stop();
    setPlayingId(null);
  }, []);

  const togglePreview = async (voice: Voice) => {
    if (playingId === voice.id) {
      stopPreview();
      return;
    }
    setPreviewBusyId(voice.id);
    try {
      if (!previewRef.current) previewRef.current = new WavPlayer();
      const player = previewRef.current;
      player.stop();
      const bytes = await client.fetchVoiceAudio(voice.id);
      await player.load(bytes.data, voice.sample_rate ?? 24000);
      setPlayingId(voice.id);
      const unsub = player.onEnded(() => {
        setPlayingId(null);
        unsub();
      });
      await player.play();
    } catch (e) {
      setPlayingId(null);
      onToast({
        title: "Preview failed",
        body: e instanceof Error ? e.message : String(e),
        tone: "error",
      });
    } finally {
      setPreviewBusyId(null);
    }
  };

  const downloadOne = async (voice: Voice) => {
    try {
      const { data, filename } = await client.fetchVoiceAudio(voice.id);
      downloadBlob(data, filename);
      onToast({ title: "Downloaded", body: voice.name, tone: "success" });
    } catch (e) {
      onToast({
        title: "Download failed",
        body: e instanceof Error ? e.message : String(e),
        tone: "error",
      });
    }
  };

  const downloadAll = async () => {
    if (fileVoices.length === 0) return;
    setExportBusy(true);
    try {
      const bytes = await client.exportVoicesZip();
      downloadBlob(bytes, "sonora-voices.zip", "application/zip");
      onToast({
        title: "Export ready",
        body: `${fileVoices.length} samples in zip`,
        tone: "success",
      });
    } catch (e) {
      onToast({
        title: "Export failed",
        body: e instanceof Error ? e.message : String(e),
        tone: "error",
      });
    } finally {
      setExportBusy(false);
    }
  };

  const confirmDelete = async () => {
    if (!deleteTarget) return;
    setDeleteBusy(true);
    try {
      if (playingId === deleteTarget.id) stopPreview();
      await client.deleteVoice(deleteTarget.id);
      setDeleteTarget(null);
      await onRefresh();
      onToast({
        title: "Voice deleted",
        body: deleteTarget.name,
        tone: "info",
      });
    } catch (e) {
      onToast({
        title: "Could not delete",
        body: e instanceof Error ? e.message : String(e),
        tone: "error",
      });
    } finally {
      setDeleteBusy(false);
    }
  };

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <header className="mb-5 flex flex-wrap items-end justify-between gap-4">
        <div className="min-w-0">
          <h1 className="text-[22px] font-semibold tracking-tight text-[var(--color-fg)]">
            Voices
          </h1>
          <p className="mt-1 max-w-xl text-[13px] leading-relaxed text-[var(--color-muted)]">
            Clone library and your uploads for VibeVoice / Chatterbox /
            OmniVoice / VoxCPM, plus Kokoro and Qwen speaker samples you can
            preview and download. Built-in library stays protected.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <Button
            variant="secondary"
            icon={DownloadSimple}
            disabled={exportBusy || fileVoices.length + engineVoices.filter(voiceHasSampleAudio).length === 0}
            onClick={() => void downloadAll()}
          >
            {exportBusy ? "Exporting…" : "Download all"}
          </Button>
          <Button icon={Plus} onClick={() => setAddOpen(true)}>
            Add voice
          </Button>
        </div>
      </header>

      <div className="mb-4 flex flex-wrap items-center gap-3">
        <div className="inline-flex rounded-full border border-[var(--color-border)] bg-[var(--color-inset)] p-0.5">
          {(
            [
              ["all", `All (${listedVoices.length})`],
              ["library", `Library (${libraryCount})`],
              ["engines", `Engines (${enginesCount})`],
              ["yours", `Yours (${yoursCount})`],
            ] as const
          ).map(([id, label]) => (
            <button
              key={id}
              type="button"
              onClick={() => setTab(id)}
              className={cn(
                "rounded-full px-3.5 py-1.5 text-[12px] font-medium transition-colors",
                tab === id
                  ? "bg-[var(--color-surface-2)] text-[var(--color-fg)] shadow-sm"
                  : "text-[var(--color-muted)] hover:text-[var(--color-fg)]",
              )}
            >
              {label}
            </button>
          ))}
        </div>

        <label className="relative ml-auto min-w-[200px] flex-1 max-w-sm">
          <MagnifyingGlass
            size={14}
            className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-[var(--color-faint)]"
          />
          <input
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Search voices…"
            className="h-9 w-full rounded-full border border-[var(--color-border)] bg-[var(--color-surface-2)] py-0 pl-9 pr-3 text-[13px] text-[var(--color-fg)] outline-none placeholder:text-[var(--color-faint)] focus:border-[var(--color-accent)]/50"
          />
        </label>
      </div>

      <div className="min-h-0 flex-1 overflow-auto rounded-[var(--radius-lg)] border border-[var(--color-border)] bg-[var(--color-surface)]">
        {filtered.length === 0 ? (
          <div className="flex flex-col items-center justify-center gap-3 px-6 py-20 text-center">
            <div className="flex h-12 w-12 items-center justify-center rounded-full bg-[var(--color-accent-soft)] text-[var(--color-accent)]">
              <Waveform size={22} weight="bold" />
            </div>
            <div>
              <p className="text-[14px] font-medium text-[var(--color-fg)]">
                {tab === "yours"
                  ? "No uploads yet"
                  : tab === "engines"
                    ? "No engine speakers listed"
                    : "No voices match"}
              </p>
              <p className="mt-1 max-w-sm text-[12px] text-[var(--color-muted)]">
                {tab === "yours"
                  ? "Upload a clean 1–60s clip or record one now — cloning engines will use it as the voice identity."
                  : tab === "engines"
                    ? "Kokoro and Qwen speakers appear here. Generate listen clips with tools/gen_voice_samples.py to enable Preview."
                    : "Try another tab or clear the search."}
              </p>
            </div>
            {tab === "yours" ? (
              <Button icon={Plus} onClick={() => setAddOpen(true)}>
                Add voice
              </Button>
            ) : null}
          </div>
        ) : (
          <ul className="divide-y divide-[var(--color-border)]">
            {filtered.map((v) => {
              const yours = isUserVoice(v);
              const playing = playingId === v.id;
              const compatible = voiceUsableByEngine(
                v,
                activeEngine,
                activeEngineInfo?.supports_voice_cloning ?? false,
              );
              const compatibleEngines = enginesForVoice(v, engines);
              return (
                <li
                  key={v.id}
                  className="flex flex-wrap items-center gap-3 px-4 py-3.5 transition-colors hover:bg-white/[0.02]"
                >
                  <VoiceAvatar voice={v} apiBase={client.api} size={52} />
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="truncate text-[14px] font-medium text-[var(--color-fg)]">
                        {v.name}
                      </span>
                      <span
                        className={cn(
                          "rounded-full px-2 py-0.5 text-[10px] font-medium uppercase tracking-wide",
                          yours
                            ? "bg-[var(--color-accent-soft)] text-[var(--color-accent-2)]"
                            : isEngineCatalogVoice(v)
                              ? "bg-[var(--color-accent-soft)] text-[var(--color-accent)]"
                              : "bg-[var(--color-inset)] text-[var(--color-faint)]",
                        )}
                      >
                        {yours
                          ? "Yours"
                          : isEngineCatalogVoice(v)
                            ? v.engine ?? "Engine"
                            : "Library"}
                      </span>
                      {isEngineCatalogVoice(v) && !voiceHasSampleAudio(v) ? (
                        <span
                          className="rounded-full bg-[var(--color-inset)] px-2 py-0.5 text-[10px] font-medium text-[var(--color-faint)]"
                          title="Run tools/gen_voice_samples.py to create a listen clip"
                        >
                          No sample
                        </span>
                      ) : null}
                      {!compatible ? (
                        <span
                          className="rounded-full bg-[var(--color-danger)]/10 px-2 py-0.5 text-[10px] font-medium text-[var(--color-danger)]"
                          title={
                            compatibleEngines.length
                              ? `Needs ${compatibleEngines.map((e) => e.display_name).join(", ")}`
                              : "No installed engine supports this voice"
                          }
                        >
                          Switch engine
                        </span>
                      ) : null}
                    </div>
                    <p className="mt-0.5 truncate text-[12px] text-[var(--color-faint)]">
                      {[
                        v.gender,
                        v.language,
                        v.duration_sec != null
                          ? formatClock(v.duration_sec)
                          : null,
                        v.size_bytes != null
                          ? formatBytes(v.size_bytes)
                          : null,
                      ]
                        .filter(Boolean)
                        .join(" · ")}
                    </p>
                  </div>

                  <div className="flex shrink-0 items-center gap-1">
                    {voiceHasSampleAudio(v) ? (
                      <>
                        <IconBtn
                          label={playing ? "Pause preview" : "Preview"}
                          onClick={() => void togglePreview(v)}
                          disabled={previewBusyId === v.id}
                        >
                          {previewBusyId === v.id ? (
                            <span className="inline-block h-3.5 w-3.5 animate-spin rounded-full border-2 border-current border-t-transparent" />
                          ) : playing ? (
                            <Pause size={16} weight="fill" />
                          ) : (
                            <Play size={16} weight="fill" />
                          )}
                        </IconBtn>
                        <IconBtn
                          label="Download"
                          onClick={() => void downloadOne(v)}
                        >
                          <DownloadSimple size={16} weight="bold" />
                        </IconBtn>
                      </>
                    ) : null}
                    <Button
                      variant={compatible ? "secondary" : "soft"}
                      className="h-8 px-3 text-[11px]"
                      onClick={() => requestUse(v)}
                    >
                      Use
                    </Button>
                    {yours ? (
                      <>
                        <IconBtn
                          label="Edit details"
                          onClick={() => setEditTarget(v)}
                        >
                          <PencilSimple size={16} weight="bold" />
                        </IconBtn>
                        <IconBtn
                          label="Delete"
                          danger
                          onClick={() => setDeleteTarget(v)}
                        >
                          <Trash size={16} weight="bold" />
                        </IconBtn>
                      </>
                    ) : null}
                  </div>
                </li>
              );
            })}
          </ul>
        )}
      </div>

      <AddVoiceSheet
        open={addOpen}
        client={client}
        onClose={() => setAddOpen(false)}
        onDone={async (id) => {
          setAddOpen(false);
          await onRefresh();
          onToast({
            title: "Voice added",
            body: "Ready for cloning engines.",
            tone: "success",
          });
          const added = voices.find((v) => v.id === id);
          // Fresh uploads aren't in `voices` yet — treat as clone ref.
          const synthetic: Voice = added ?? {
            id,
            name: id,
            gender: null,
            language: null,
            source: "upload",
            engine: "vibevoice",
            reference_transcript: null,
          };
          requestUse(synthetic);
        }}
        onError={(msg) =>
          onToast({ title: "Upload failed", body: msg, tone: "error" })
        }
      />

      <EditVoiceSheet
        voice={editTarget}
        client={client}
        apiBase={client.api}
        onClose={() => setEditTarget(null)}
        onSaved={async () => {
          setEditTarget(null);
          await onRefresh();
          onToast({
            title: "Voice updated",
            body: "Name and details saved.",
            tone: "success",
          });
        }}
        onError={(msg) =>
          onToast({ title: "Couldn’t save", body: msg, tone: "error" })
        }
      />

      <UseVoiceCompatDialog
        voice={useTarget}
        engines={engines}
        activeEngine={activeEngine}
        activeLabel={activeEngineInfo?.display_name ?? activeEngine}
        switchingTo={switchingTo}
        apiBase={client.api}
        onClose={() => setUseTarget(null)}
        onSwitch={(engineName) => {
          if (!useTarget) return;
          const id = useTarget.id;
          setUseTarget(null);
          void onUseVoice(id, engineName);
        }}
      />

      <ConfirmDialog
        open={Boolean(deleteTarget)}
        title="Delete this voice?"
        body={
          deleteTarget
            ? `“${deleteTarget.name}” will be removed from your uploads. Built-in library voices are never deleted.`
            : ""
        }
        confirmLabel="Delete"
        danger
        busy={deleteBusy}
        onCancel={() => {
          if (!deleteBusy) setDeleteTarget(null);
        }}
        onConfirm={() => void confirmDelete()}
      />
    </div>
  );
}

function IconBtn({
  label,
  onClick,
  disabled,
  danger,
  children,
}: {
  label: string;
  onClick: () => void;
  disabled?: boolean;
  danger?: boolean;
  children: ReactNode;
}) {
  return (
    <button
      type="button"
      title={label}
      aria-label={label}
      disabled={disabled}
      onClick={onClick}
      className={cn(
        "inline-flex h-8 w-8 items-center justify-center rounded-full text-[var(--color-muted)] transition-colors hover:bg-[var(--color-inset)] hover:text-[var(--color-fg)] disabled:opacity-40",
        danger && "hover:bg-[var(--color-danger)]/15 hover:text-[var(--color-danger)]",
      )}
    >
      {children}
    </button>
  );
}

function UseVoiceCompatDialog({
  voice,
  engines,
  activeEngine,
  activeLabel,
  switchingTo,
  apiBase,
  onClose,
  onSwitch,
}: {
  voice: Voice | null;
  engines: EngineInfo[];
  activeEngine: string | null;
  activeLabel: string | null;
  switchingTo: string | null;
  apiBase: string;
  onClose: () => void;
  onSwitch: (engineName: string) => void;
}) {
  if (!voice) return null;

  const compatible = enginesForVoice(voice, engines);
  const busy = Boolean(switchingTo);

  return (
    <div className="fixed inset-0 z-[90] flex items-end justify-center p-4 sm:items-center">
      <button
        type="button"
        className="absolute inset-0 bg-black/65 backdrop-blur-[2px]"
        aria-label="Dismiss"
        onClick={onClose}
        disabled={busy}
      />
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="use-voice-title"
        className="relative w-full max-w-[440px] rounded-[20px] border border-[var(--color-border)] bg-[var(--color-surface-2)] p-5 shadow-[var(--shadow-frost)]"
      >
        <button
          type="button"
          className="absolute right-3 top-3 rounded-md p-1 text-[var(--color-faint)] hover:bg-white/5 hover:text-[var(--color-fg)]"
          onClick={onClose}
          disabled={busy}
          aria-label="Close"
        >
          <X size={14} weight="bold" />
        </button>

        <div className="flex gap-3 pr-6">
          <VoiceAvatar voice={voice} apiBase={apiBase} size={56} className="mt-0.5" />
          <div className="min-w-0">
            <h2
              id="use-voice-title"
              className="text-[16px] font-semibold tracking-tight text-[var(--color-fg)]"
            >
              Switch engine to use {voice.name}
            </h2>
            <p className="mt-1.5 text-[13px] leading-relaxed text-[var(--color-muted)]">
              {activeLabel ? (
                <>
                  <span className="text-[var(--color-fg)]">{activeLabel}</span>{" "}
                  can’t use this reference clip. Generate with one of these
                  engines instead:
                </>
              ) : (
                <>Choose an engine that supports this voice:</>
              )}
            </p>
          </div>
        </div>

        <ul className="mt-4 max-h-[280px] space-y-2 overflow-auto">
          {compatible.length === 0 ? (
            <li className="rounded-[14px] border border-[var(--color-border)] bg-[var(--color-inset)] px-3.5 py-3 text-[12px] text-[var(--color-muted)]">
              No installed engine supports this voice yet. Open Engines to
              install a cloning model (VibeVoice, Chatterbox, OmniVoice, or
              VoxCPM).
            </li>
          ) : (
            compatible.map((eng) => {
              const needsDl = engineNeedsWeightDownload(eng);
              const isSwitching = switchingTo === eng.name;
              const isActive = eng.name === activeEngine;
              return (
                <li
                  key={eng.name}
                  className="flex items-center gap-3 rounded-[14px] border border-[var(--color-border)] bg-[var(--color-inset)] px-3.5 py-3"
                >
                  <div className="min-w-0 flex-1">
                    <div className="truncate text-[13px] font-medium text-[var(--color-fg)]">
                      {eng.display_name}
                    </div>
                    <p className="mt-0.5 text-[11px] text-[var(--color-faint)]">
                      {isActive
                        ? "Current engine"
                        : needsDl
                          ? "Weights needed — download first"
                          : !eng.installed
                            ? "Install required"
                            : "Ready to switch"}
                    </p>
                  </div>
                  <Button
                    size="sm"
                    icon={ArrowsClockwise}
                    disabled={busy || isActive}
                    onClick={() => onSwitch(eng.name)}
                  >
                    {isSwitching
                      ? "Switching…"
                      : needsDl
                        ? "Download & use"
                        : !eng.installed
                          ? "Install & use"
                          : "Switch & use"}
                  </Button>
                </li>
              );
            })
          )}
        </ul>

        <div className="mt-4 flex justify-end">
          <Button variant="secondary" onClick={onClose} disabled={busy}>
            Cancel
          </Button>
        </div>
      </div>
    </div>
  );
}

function AddVoiceSheet({
  open,
  client,
  onClose,
  onDone,
  onError,
}: {
  open: boolean;
  client: BackendClient;
  onClose: () => void;
  onDone: (id: string) => void | Promise<void>;
  onError: (msg: string) => void;
}) {
  const [mode, setMode] = useState<"upload" | "record">("upload");
  const [name, setName] = useState("");
  const [gender, setGender] = useState("");
  const [language, setLanguage] = useState("en");
  const [file, setFile] = useState<File | null>(null);
  const [avatarFile, setAvatarFile] = useState<File | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [recording, setRecording] = useState(false);
  const [recSec, setRecSec] = useState(0);
  const [recordedBlob, setRecordedBlob] = useState<Blob | null>(null);
  const mediaRef = useRef<MediaRecorder | null>(null);
  const chunksRef = useRef<Blob[]>([]);
  const timerRef = useRef<number | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);

  const reset = () => {
    setName("");
    setGender("");
    setLanguage("en");
    setFile(null);
    setAvatarFile(null);
    setError(null);
    setRecordedBlob(null);
    setRecSec(0);
    setRecording(false);
    setMode("upload");
  };

  useEffect(() => {
    if (!open) return;
    return () => {
      if (timerRef.current) window.clearInterval(timerRef.current);
      mediaRef.current?.stop();
      streamRef.current?.getTracks().forEach((t) => t.stop());
    };
  }, [open]);

  if (!open) return null;

  const handleClose = () => {
    if (busy || recording) return;
    reset();
    onClose();
  };

  const startRecording = async () => {
    setError(null);
    setRecordedBlob(null);
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      streamRef.current = stream;
      const mime = MediaRecorder.isTypeSupported("audio/webm;codecs=opus")
        ? "audio/webm;codecs=opus"
        : "audio/webm";
      const rec = new MediaRecorder(stream, { mimeType: mime });
      chunksRef.current = [];
      rec.ondataavailable = (e) => {
        if (e.data.size > 0) chunksRef.current.push(e.data);
      };
      rec.onstop = () => {
        const blob = new Blob(chunksRef.current, { type: mime });
        setRecordedBlob(blob);
        stream.getTracks().forEach((t) => t.stop());
        streamRef.current = null;
      };
      mediaRef.current = rec;
      rec.start(200);
      setRecording(true);
      setRecSec(0);
      timerRef.current = window.setInterval(() => {
        setRecSec((s) => {
          if (s + 1 >= 60) {
            stopRecording();
            return 60;
          }
          return s + 1;
        });
      }, 1000);
    } catch (e) {
      setError(
        e instanceof Error
          ? e.message
          : "Microphone access denied or unavailable",
      );
    }
  };

  const stopRecording = () => {
    if (timerRef.current) {
      window.clearInterval(timerRef.current);
      timerRef.current = null;
    }
    if (mediaRef.current && mediaRef.current.state !== "inactive") {
      mediaRef.current.stop();
    }
    mediaRef.current = null;
    setRecording(false);
  };

  const submit = async () => {
    setBusy(true);
    setError(null);
    try {
      let payload: Blob;
      let filename: string;
      if (mode === "upload") {
        if (!file) {
          setError("Choose an audio file (1–60 seconds).");
          setBusy(false);
          return;
        }
        payload = file;
        filename = file.name;
      } else {
        if (!recordedBlob) {
          setError("Record a clip before saving.");
          setBusy(false);
          return;
        }
        if (recSec < 1) {
          setError("Recording must be at least 1 second.");
          setBusy(false);
          return;
        }
        payload = await blobToMonoWav(recordedBlob);
        filename = "recording.wav";
      }
      const result = await client.uploadVoice(payload, {
        name: name.trim() || undefined,
        gender: gender || undefined,
        language: language.trim() || undefined,
        filename,
        avatar: avatarFile,
        avatarFilename: avatarFile?.name,
      });
      reset();
      await onDone(result.id);
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      setError(msg);
      onError(msg);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="fixed inset-0 z-[90] flex items-end justify-center p-4 sm:items-center">
      <button
        type="button"
        className="absolute inset-0 bg-black/65 backdrop-blur-[2px]"
        aria-label="Dismiss"
        onClick={handleClose}
        disabled={busy || recording}
      />
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="add-voice-title"
        className="relative w-full max-w-[440px] rounded-[20px] border border-[var(--color-border)] bg-[var(--color-surface-2)] p-5 shadow-[var(--shadow-frost)]"
      >
        <button
          type="button"
          className="absolute right-3 top-3 rounded-md p-1 text-[var(--color-faint)] hover:bg-white/5 hover:text-[var(--color-fg)]"
          onClick={handleClose}
          disabled={busy || recording}
          aria-label="Close"
        >
          <X size={14} weight="bold" />
        </button>

        <h2
          id="add-voice-title"
          className="pr-8 text-[16px] font-semibold tracking-tight text-[var(--color-fg)]"
        >
          Add custom voice
        </h2>
        <p className="mt-1 text-[12px] leading-relaxed text-[var(--color-muted)]">
          Clean mono speech, 1–60 seconds. No music or overlapping talk — cloning
          quality depends on the sample.
        </p>

        <div className="mt-4 inline-flex rounded-full border border-[var(--color-border)] bg-[var(--color-inset)] p-0.5">
          <button
            type="button"
            className={cn(
              "inline-flex items-center gap-1.5 rounded-full px-3.5 py-1.5 text-[12px] font-medium",
              mode === "upload"
                ? "bg-[var(--color-surface-2)] text-[var(--color-fg)]"
                : "text-[var(--color-muted)]",
            )}
            onClick={() => setMode("upload")}
            disabled={busy || recording}
          >
            <UploadSimple size={14} weight="bold" />
            Upload
          </button>
          <button
            type="button"
            className={cn(
              "inline-flex items-center gap-1.5 rounded-full px-3.5 py-1.5 text-[12px] font-medium",
              mode === "record"
                ? "bg-[var(--color-surface-2)] text-[var(--color-fg)]"
                : "text-[var(--color-muted)]",
            )}
            onClick={() => setMode("record")}
            disabled={busy || recording}
          >
            <Microphone size={14} weight="bold" />
            Record
          </button>
        </div>

        <div className="mt-4 space-y-3">
          {mode === "upload" ? (
            <div>
              <input
                ref={fileInputRef}
                type="file"
                accept=".wav,.mp3,.flac,.ogg,audio/*"
                className="hidden"
                onChange={(e) => setFile(e.target.files?.[0] ?? null)}
              />
              <button
                type="button"
                onClick={() => fileInputRef.current?.click()}
                className="flex w-full flex-col items-center gap-2 rounded-[14px] border border-dashed border-[var(--color-border-strong)] bg-[var(--color-inset)] px-4 py-6 text-center transition-colors hover:border-[var(--color-accent)]/40"
              >
                <UploadSimple
                  size={22}
                  className="text-[var(--color-accent)]"
                  weight="bold"
                />
                <span className="text-[13px] font-medium text-[var(--color-fg)]">
                  {file ? file.name : "Choose audio file"}
                </span>
                <span className="text-[11px] text-[var(--color-faint)]">
                  WAV, MP3, FLAC, or OGG
                </span>
              </button>
            </div>
          ) : (
            <div className="rounded-[14px] border border-[var(--color-border)] bg-[var(--color-inset)] px-4 py-5 text-center">
              <div
                className={cn(
                  "mx-auto mb-3 flex h-14 w-14 items-center justify-center rounded-full",
                  recording
                    ? "bg-[var(--color-danger)]/20 text-[var(--color-danger)]"
                    : "bg-[var(--color-accent-soft)] text-[var(--color-accent)]",
                )}
              >
                <Microphone size={24} weight="fill" />
              </div>
              <p className="font-mono text-[20px] tabular-nums text-[var(--color-fg)]">
                {formatClock(recSec)}
                <span className="text-[13px] text-[var(--color-faint)]"> / 1:00</span>
              </p>
              <p className="mt-1 text-[11px] text-[var(--color-faint)]">
                {recording
                  ? "Recording…"
                  : recordedBlob
                    ? "Take captured — save to add it"
                    : "Speak clearly into your mic"}
              </p>
              <div className="mt-4 flex justify-center gap-2">
                {recording ? (
                  <Button variant="danger" onClick={stopRecording}>
                    Stop
                  </Button>
                ) : (
                  <Button
                    icon={Microphone}
                    onClick={() => void startRecording()}
                    disabled={busy}
                  >
                    {recordedBlob ? "Re-record" : "Start"}
                  </Button>
                )}
              </div>
            </div>
          )}

          <label className="block">
            <span className="mb-1 block text-[11px] text-[var(--color-faint)]">
              Display name
            </span>
            <input
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="e.g. Maya"
              className="h-10 w-full rounded-[12px] border border-[var(--color-border)] bg-[var(--color-surface)] px-3 text-[13px] text-[var(--color-fg)] outline-none focus:border-[var(--color-accent)]/50"
            />
          </label>

          <AvatarPickerField
            file={avatarFile}
            onChange={setAvatarFile}
            disabled={busy || recording}
          />

          <div className="grid grid-cols-2 gap-3">
            <label className="block">
              <span className="mb-1 block text-[11px] text-[var(--color-faint)]">
                Gender
              </span>
              <select
                value={gender}
                onChange={(e) => setGender(e.target.value)}
                className="h-10 w-full appearance-none rounded-[12px] border border-[var(--color-border)] bg-[var(--color-surface)] px-3 text-[13px] text-[var(--color-fg)] outline-none"
              >
                <option value="">—</option>
                <option value="woman">Woman</option>
                <option value="man">Man</option>
                <option value="nonbinary">Non-binary</option>
              </select>
            </label>
            <label className="block">
              <span className="mb-1 block text-[11px] text-[var(--color-faint)]">
                Language
              </span>
              <input
                value={language}
                onChange={(e) => setLanguage(e.target.value)}
                placeholder="en"
                className="h-10 w-full rounded-[12px] border border-[var(--color-border)] bg-[var(--color-surface)] px-3 text-[13px] text-[var(--color-fg)] outline-none focus:border-[var(--color-accent)]/50"
              />
            </label>
          </div>

          {error ? (
            <p className="rounded-[10px] border border-[var(--color-danger)]/30 bg-[var(--color-danger)]/10 px-3 py-2 text-[12px] text-[var(--color-danger)]">
              {error}
            </p>
          ) : null}
        </div>

        <div className="mt-5 flex justify-end gap-2">
          <Button
            variant="secondary"
            onClick={handleClose}
            disabled={busy || recording}
          >
            Cancel
          </Button>
          <Button
            onClick={() => void submit()}
            disabled={
              busy ||
              recording ||
              (mode === "upload" ? !file : !recordedBlob)
            }
          >
            {busy ? "Saving…" : "Save voice"}
          </Button>
        </div>
      </div>
    </div>
  );
}

function EditVoiceSheet({
  voice,
  client,
  apiBase,
  onClose,
  onSaved,
  onError,
}: {
  voice: Voice | null;
  client: BackendClient;
  apiBase: string;
  onClose: () => void;
  onSaved: () => void | Promise<void>;
  onError: (msg: string) => void;
}) {
  const [name, setName] = useState("");
  const [gender, setGender] = useState("");
  const [language, setLanguage] = useState("");
  const [avatarFile, setAvatarFile] = useState<File | null>(null);
  const [clearAvatar, setClearAvatar] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!voice) return;
    setName(voice.name ?? "");
    const g = (voice.gender ?? "").toLowerCase();
    setGender(
      g === "male" || g === "man"
        ? "man"
        : g === "female" || g === "woman"
          ? "woman"
          : g === "nonbinary"
            ? "nonbinary"
            : "",
    );
    setLanguage(voice.language ?? "");
    setAvatarFile(null);
    setClearAvatar(false);
    setError(null);
    setBusy(false);
  }, [voice]);

  if (!voice) return null;

  const submit = async () => {
    const trimmed = name.trim();
    if (!trimmed) {
      setError("Display name is required.");
      return;
    }
    setBusy(true);
    setError(null);
    try {
      await client.updateVoiceMeta(voice.id, {
        name: trimmed,
        gender: gender || "",
        language: language.trim(),
      });
      if (avatarFile) {
        await client.uploadVoiceAvatar(voice.id, avatarFile, avatarFile.name);
      } else if (clearAvatar && voice.has_avatar) {
        await client.clearVoiceAvatar(voice.id);
      }
      await onSaved();
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      setError(msg);
      onError(msg);
    } finally {
      setBusy(false);
    }
  };

  const showExisting =
    Boolean(voice.has_avatar) && !clearAvatar && !avatarFile;

  return (
    <div className="fixed inset-0 z-[90] flex items-end justify-center p-4 sm:items-center">
      <button
        type="button"
        className="absolute inset-0 bg-black/65 backdrop-blur-[2px]"
        aria-label="Dismiss"
        onClick={() => {
          if (!busy) onClose();
        }}
        disabled={busy}
      />
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="edit-voice-title"
        className="relative w-full max-w-[440px] rounded-[20px] border border-[var(--color-border)] bg-[var(--color-surface-2)] p-5 shadow-[var(--shadow-frost)]"
      >
        <button
          type="button"
          className="absolute right-3 top-3 rounded-md p-1 text-[var(--color-faint)] hover:bg-white/5 hover:text-[var(--color-fg)]"
          onClick={onClose}
          disabled={busy}
          aria-label="Close"
        >
          <X size={14} weight="bold" />
        </button>

        <div className="min-w-0 pr-6">
          <h2
            id="edit-voice-title"
            className="text-[16px] font-semibold tracking-tight text-[var(--color-fg)]"
          >
            Edit voice
          </h2>
          <p className="mt-1 text-[12px] text-[var(--color-faint)]">
            Update the display name, labels, and portrait for this upload.
          </p>
        </div>

        <div className="mt-4 space-y-3">
          <AvatarPickerField
            file={avatarFile}
            onChange={(f) => {
              setAvatarFile(f);
              if (f) setClearAvatar(false);
            }}
            disabled={busy}
            existingPreview={
              showExisting ? (
                <VoiceAvatar voice={voice} apiBase={apiBase} size={64} />
              ) : null
            }
            onClearExisting={
              voice.has_avatar
                ? () => {
                    setAvatarFile(null);
                    setClearAvatar(true);
                  }
                : undefined
            }
            onRestoreExisting={
              clearAvatar
                ? () => {
                    setAvatarFile(null);
                    setClearAvatar(false);
                  }
                : undefined
            }
            cleared={clearAvatar}
          />

          <label className="block">
            <span className="mb-1 block text-[11px] text-[var(--color-faint)]">
              Display name
            </span>
            <input
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="e.g. Maya"
              className="h-10 w-full rounded-[12px] border border-[var(--color-border)] bg-[var(--color-surface)] px-3 text-[13px] text-[var(--color-fg)] outline-none focus:border-[var(--color-accent)]/50"
              autoFocus
            />
          </label>

          <div className="grid grid-cols-2 gap-3">
            <label className="block">
              <span className="mb-1 block text-[11px] text-[var(--color-faint)]">
                Gender
              </span>
              <select
                value={gender}
                onChange={(e) => setGender(e.target.value)}
                className="h-10 w-full appearance-none rounded-[12px] border border-[var(--color-border)] bg-[var(--color-surface)] px-3 text-[13px] text-[var(--color-fg)] outline-none"
              >
                <option value="">—</option>
                <option value="woman">Woman</option>
                <option value="man">Man</option>
                <option value="nonbinary">Non-binary</option>
              </select>
            </label>
            <label className="block">
              <span className="mb-1 block text-[11px] text-[var(--color-faint)]">
                Language
              </span>
              <input
                value={language}
                onChange={(e) => setLanguage(e.target.value)}
                placeholder="en"
                className="h-10 w-full rounded-[12px] border border-[var(--color-border)] bg-[var(--color-surface)] px-3 text-[13px] text-[var(--color-fg)] outline-none focus:border-[var(--color-accent)]/50"
              />
            </label>
          </div>

          {error ? (
            <p className="rounded-[10px] border border-[var(--color-danger)]/30 bg-[var(--color-danger)]/10 px-3 py-2 text-[12px] text-[var(--color-danger)]">
              {error}
            </p>
          ) : null}
        </div>

        <div className="mt-5 flex justify-end gap-2">
          <Button variant="secondary" onClick={onClose} disabled={busy}>
            Cancel
          </Button>
          <Button onClick={() => void submit()} disabled={busy || !name.trim()}>
            {busy ? "Saving…" : "Save changes"}
          </Button>
        </div>
      </div>
    </div>
  );
}

function AvatarPickerField({
  file,
  onChange,
  disabled,
  existingPreview,
  onClearExisting,
  onRestoreExisting,
  cleared,
}: {
  file: File | null;
  onChange: (file: File | null) => void;
  disabled?: boolean;
  existingPreview?: ReactNode;
  onClearExisting?: () => void;
  onRestoreExisting?: () => void;
  cleared?: boolean;
}) {
  const inputRef = useRef<HTMLInputElement>(null);
  const [previewUrl, setPreviewUrl] = useState<string | null>(null);

  useEffect(() => {
    if (!file) {
      setPreviewUrl(null);
      return;
    }
    const url = URL.createObjectURL(file);
    setPreviewUrl(url);
    return () => URL.revokeObjectURL(url);
  }, [file]);

  return (
    <div className="block">
      <span className="mb-1 block text-[11px] text-[var(--color-faint)]">
        Avatar{" "}
        <span className="text-[var(--color-faint)]/70">(optional)</span>
      </span>
      <div className="flex items-center gap-3 rounded-[12px] border border-[var(--color-border)] bg-[var(--color-inset)] px-3 py-2.5">
        <div className="voice-avatar relative h-16 w-16 overflow-hidden bg-[var(--color-surface-2)]">
          {previewUrl ? (
            <img
              src={previewUrl}
              alt=""
              className="h-full w-full object-cover"
              draggable={false}
            />
          ) : existingPreview && !cleared ? (
            existingPreview
          ) : (
            <span className="flex h-full w-full items-center justify-center text-[10px] text-[var(--color-faint)]">
              None
            </span>
          )}
        </div>
        <div className="min-w-0 flex-1">
          <p className="truncate text-[12px] text-[var(--color-muted)]">
            {file
              ? file.name
              : cleared
                ? "Will remove on save"
                : existingPreview
                  ? "Current portrait"
                  : "JPG, PNG, or WebP — cropped to square"}
          </p>
          <div className="mt-1.5 flex flex-wrap gap-1.5">
            <Button
              type="button"
              variant="secondary"
              className="h-7 px-2.5 text-[11px]"
              disabled={disabled}
              onClick={() => inputRef.current?.click()}
            >
              {file || existingPreview ? "Change" : "Choose image"}
            </Button>
            {file ? (
              <Button
                type="button"
                variant="ghost"
                className="h-7 px-2.5 text-[11px]"
                disabled={disabled}
                onClick={() => onChange(null)}
              >
                Undo
              </Button>
            ) : null}
            {!file && onClearExisting && existingPreview && !cleared ? (
              <Button
                type="button"
                variant="ghost"
                className="h-7 px-2.5 text-[11px] text-[var(--color-danger)]"
                disabled={disabled}
                onClick={onClearExisting}
              >
                Remove
              </Button>
            ) : null}
            {cleared ? (
              <Button
                type="button"
                variant="ghost"
                className="h-7 px-2.5 text-[11px]"
                disabled={disabled}
                onClick={() => onRestoreExisting?.()}
              >
                Keep current
              </Button>
            ) : null}
          </div>
        </div>
        <input
          ref={inputRef}
          type="file"
          accept="image/jpeg,image/png,image/webp,image/gif,.jpg,.jpeg,.png,.webp,.gif"
          className="hidden"
          disabled={disabled}
          onChange={(e) => {
            const next = e.target.files?.[0] ?? null;
            onChange(next);
            e.target.value = "";
          }}
        />
      </div>
    </div>
  );
}
