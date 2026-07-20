import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type ChangeEvent,
} from "react";
import {
  CircleNotch,
  ClipboardText,
  DownloadSimple,
  FileAudio,
  FileVideo,
  Microphone,
  Stop,
  Trash,
  UploadSimple,
  Waveform,
} from "@phosphor-icons/react";
import { Button } from "@/components/ui/button";
import {
  blobToMonoWav,
  downloadBlob,
  formatClock,
} from "@/lib/audio";
import type {
  AsrSegment,
  AsrStatus,
  AsrTranscribeResult,
  BackendClient,
} from "@/lib/backend";
import { cn } from "@/lib/utils";

const ACCEPT = [
  "audio/wav",
  "audio/mpeg",
  "audio/flac",
  "audio/ogg",
  "audio/mp4",
  "audio/webm",
  "video/mp4",
  "video/webm",
  "video/quicktime",
  "video/x-matroska",
  "video/x-msvideo",
  "video/mpeg",
  "video/3gpp",
  ".wav",
  ".mp3",
  ".flac",
  ".ogg",
  ".m4a",
  ".webm",
  ".mp4",
  ".m4v",
  ".mov",
  ".mkv",
  ".avi",
  ".mpeg",
  ".mpg",
  ".wmv",
  ".3gp",
  ".ts",
  ".mts",
].join(",");

const VIDEO_EXT = new Set([
  ".mp4",
  ".m4v",
  ".mov",
  ".mkv",
  ".avi",
  ".webm",
  ".mpeg",
  ".mpg",
  ".wmv",
  ".3gp",
  ".ts",
  ".mts",
]);

function fileExt(name: string): string {
  const i = name.lastIndexOf(".");
  return i >= 0 ? name.slice(i).toLowerCase() : "";
}

function isVideoFile(file: File): boolean {
  if (file.type.startsWith("video/")) return true;
  return VIDEO_EXT.has(fileExt(file.name));
}

function formatBytes(n: number): string {
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  return `${(n / (1024 * 1024)).toFixed(1)} MB`;
}

type AudioSource =
  | { kind: "none" }
  | {
      kind: "file";
      file: File;
      label: string;
      mediaKind: "audio" | "video";
    }
  | { kind: "recording"; blob: Blob; label: string; durationSec: number }
  | { kind: "take"; cacheHash: string; label: string };

export type SttPendingTake = {
  cacheHash: string;
  label: string;
} | null;

interface SttScreenProps {
  client: BackendClient;
  pendingTake: SttPendingTake;
  onConsumePendingTake: () => void;
  onOpenAsrManager: () => void;
  /** Bump when ASR weights/active model may have changed (download/switch). */
  asrEpoch?: number;
  onToast: (t: {
    title: string;
    body?: string;
    tone?: "success" | "info" | "error";
    action?: { label: string; onClick: () => void };
  }) => void;
  /** Report busy so the shell can block ASR model switches. */
  onBusyChange?: (busy: boolean) => void;
}

function formatSrtTime(sec: number): string {
  const ms = Math.max(0, Math.round(sec * 1000));
  const h = Math.floor(ms / 3_600_000);
  const m = Math.floor((ms % 3_600_000) / 60_000);
  const s = Math.floor((ms % 60_000) / 1000);
  const frac = ms % 1000;
  return `${String(h).padStart(2, "0")}:${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")},${String(frac).padStart(3, "0")}`;
}

function formatVttTime(sec: number): string {
  return formatSrtTime(sec).replace(",", ".");
}

function toSrt(segments: AsrSegment[]): string {
  return segments
    .map(
      (seg, i) =>
        `${i + 1}\n${formatSrtTime(seg.start)} --> ${formatSrtTime(seg.end)}\n${seg.text.trim()}\n`,
    )
    .join("\n");
}

function toVtt(segments: AsrSegment[]): string {
  const body = segments
    .map(
      (seg) =>
        `${formatVttTime(seg.start)} --> ${formatVttTime(seg.end)}\n${seg.text.trim()}\n`,
    )
    .join("\n");
  return `WEBVTT\n\n${body}`;
}

export function SttScreen({
  client,
  pendingTake,
  onConsumePendingTake,
  onOpenAsrManager,
  asrEpoch = 0,
  onToast,
  onBusyChange,
}: SttScreenProps) {
  const [asr, setAsr] = useState<AsrStatus | null>(null);
  const [statusError, setStatusError] = useState<string | null>(null);
  const [source, setSource] = useState<AudioSource>({ kind: "none" });
  const [language, setLanguage] = useState("");
  const [timestamps, setTimestamps] = useState(true);
  const [transcript, setTranscript] = useState("");
  const [segments, setSegments] = useState<AsrSegment[]>([]);
  const [meta, setMeta] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [elapsedSec, setElapsedSec] = useState(0);
  const [recording, setRecording] = useState(false);
  const [recSec, setRecSec] = useState(0);

  const busyRef = useRef(false);
  const requestIdRef = useRef(0);
  const abortRef = useRef<AbortController | null>(null);
  const mediaRef = useRef<MediaRecorder | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const chunksRef = useRef<Blob[]>([]);
  const timerRef = useRef<number | null>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const recSecRef = useRef(0);

  const refreshStatus = useCallback(async () => {
    try {
      const s = await client.asrStatus();
      setAsr(s);
      setStatusError(null);
    } catch (e) {
      setStatusError(e instanceof Error ? e.message : String(e));
    }
  }, [client]);

  useEffect(() => {
    void refreshStatus();
    const id = window.setInterval(() => void refreshStatus(), 8000);
    return () => window.clearInterval(id);
  }, [refreshStatus, asrEpoch]);

  useEffect(() => {
    onBusyChange?.(busy || recording);
  }, [busy, recording, onBusyChange]);

  useEffect(() => {
    if (!pendingTake) return;
    if (busyRef.current || recording) return;
    setSource({
      kind: "take",
      cacheHash: pendingTake.cacheHash,
      label: pendingTake.label,
    });
    setError(null);
    setMeta(null);
    onConsumePendingTake();
  }, [pendingTake, recording, onConsumePendingTake]);

  useEffect(() => {
    busyRef.current = busy;
  }, [busy]);

  useEffect(() => {
    if (!busy) {
      setElapsedSec(0);
      return;
    }
    const started = Date.now();
    const id = window.setInterval(() => {
      setElapsedSec(Math.floor((Date.now() - started) / 1000));
    }, 250);
    return () => window.clearInterval(id);
  }, [busy]);

  useEffect(() => {
    return () => {
      abortRef.current?.abort();
      if (timerRef.current) window.clearInterval(timerRef.current);
      streamRef.current?.getTracks().forEach((t) => t.stop());
      if (mediaRef.current && mediaRef.current.state !== "inactive") {
        try {
          mediaRef.current.stop();
        } catch {
          /* ignore */
        }
      }
    };
  }, []);

  const stopRecording = useCallback(() => {
    if (timerRef.current) {
      window.clearInterval(timerRef.current);
      timerRef.current = null;
    }
    if (mediaRef.current && mediaRef.current.state !== "inactive") {
      mediaRef.current.stop();
    }
    mediaRef.current = null;
    setRecording(false);
  }, []);

  const startRecording = async () => {
    if (busyRef.current || recording) return;
    setError(null);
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
        const durationSec = Math.max(1, recSecRef.current || 1);
        setSource({
          kind: "recording",
          blob,
          label: `Recording · ${formatClock(durationSec)}`,
          durationSec,
        });
        stream.getTracks().forEach((t) => t.stop());
        streamRef.current = null;
      };
      mediaRef.current = rec;
      rec.start(200);
      setRecording(true);
      setRecSec(0);
      recSecRef.current = 0;
      timerRef.current = window.setInterval(() => {
        setRecSec((s) => {
          const next = s + 1;
          recSecRef.current = next;
          if (next >= 600) {
            stopRecording();
            return 600;
          }
          return next;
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

  const onPickFile = (e: ChangeEvent<HTMLInputElement>) => {
    if (busyRef.current || recording) return;
    const file = e.target.files?.[0];
    e.target.value = "";
    if (!file) return;

    const maxMb = asr?.maxUploadMb ?? 500;
    const maxBytes = maxMb * 1024 * 1024;
    if (file.size > maxBytes) {
      setError(
        `${isVideoFile(file) ? "Video" : "File"} is ${formatBytes(file.size)}; limit is ${maxMb} MB.`,
      );
      return;
    }

    const mediaKind = isVideoFile(file) ? "video" : "audio";
    setSource({
      kind: "file",
      file,
      label: file.name,
      mediaKind,
    });
    setError(null);
    setMeta(null);
  };

  const clearSource = () => {
    if (busyRef.current || recording) return;
    setSource({ kind: "none" });
    setError(null);
  };

  const clearTranscript = () => {
    if (busyRef.current) return;
    setTranscript("");
    setSegments([]);
    setMeta(null);
  };

  const cancelTranscribe = useCallback(() => {
    if (!busyRef.current) return;
    requestIdRef.current += 1;
    const abort = abortRef.current;
    abortRef.current = null;
    abort?.abort();
    void client.cancelTranscribe().catch(() => {});
    busyRef.current = false;
    setBusy(false);
    setError(null);
    setMeta("Cancelled");
  }, [client]);

  useEffect(() => {
    if (!busy) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        cancelTranscribe();
      }
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [busy, cancelTranscribe]);

  const runTranscribe = async () => {
    if (busyRef.current || recording) return;
    if (!asr?.downloaded) {
      onOpenAsrManager();
      return;
    }
    if (source.kind === "none") {
      setError("Record, upload audio/video, or pick a take before transcribing.");
      return;
    }

    const requestId = ++requestIdRef.current;
    const lang = language.trim() || null;
    const wantTs = timestamps;
    const snapSource = source;

    abortRef.current?.abort();
    const abort = new AbortController();
    abortRef.current = abort;

    busyRef.current = true;
    setBusy(true);
    setElapsedSec(0);
    setError(null);
    setMeta(
      snapSource.kind === "file" && snapSource.mediaKind === "video"
        ? "Transcribing video…"
        : "Transcribing…",
    );

    try {
      let result: AsrTranscribeResult;
      if (snapSource.kind === "take") {
        result = await client.transcribe({
          cacheHash: snapSource.cacheHash,
          language: lang,
          timestamps: wantTs,
          signal: abort.signal,
        });
      } else if (snapSource.kind === "file") {
        result = await client.transcribe({
          file: snapSource.file,
          filename: snapSource.file.name,
          language: lang,
          timestamps: wantTs,
          signal: abort.signal,
        });
      } else {
        const wav = await blobToMonoWav(snapSource.blob);
        if (abort.signal.aborted || requestId !== requestIdRef.current) return;
        result = await client.transcribe({
          file: wav,
          filename: "recording.wav",
          language: lang,
          timestamps: wantTs,
          signal: abort.signal,
        });
      }

      if (
        requestId !== requestIdRef.current ||
        abort.signal.aborted ||
        !busyRef.current
      ) {
        return;
      }

      setTranscript(result.text);
      setSegments(result.segments);
      setMeta(`${(result.inferenceMs / 1000).toFixed(1)}s`);
      void refreshStatus();
    } catch (e) {
      if (abort.signal.aborted || requestId !== requestIdRef.current) return;
      const msg = e instanceof Error ? e.message : String(e);
      const lower = msg.toLowerCase();
      if (lower.includes("abort") || lower.includes("cancel")) return;
      if (lower.includes("not downloaded") || lower.includes("asr_unavailable")) {
        onOpenAsrManager();
      }
      setError(msg);
      setMeta(null);
    } finally {
      if (requestId === requestIdRef.current) {
        busyRef.current = false;
        setBusy(false);
        if (abortRef.current === abort) abortRef.current = null;
      }
    }
  };

  const copyTranscript = async () => {
    if (!transcript.trim()) return;
    try {
      await navigator.clipboard.writeText(transcript);
      onToast({ title: "Copied", body: "Transcript copied to clipboard.", tone: "success" });
    } catch {
      onToast({ title: "Copy failed", tone: "error" });
    }
  };

  const exportSegments = (): AsrSegment[] => {
    if (segments.length > 0) return segments;
    const text = transcript.trim();
    if (!text) return [];
    // Fallback cue so SRT/VTT still export when timestamps were off.
    return [{ start: 0, end: Math.max(1, text.split(/\s+/).length * 0.4), text }];
  };

  const exportText = async (kind: "txt" | "srt" | "vtt") => {
    if (!transcript.trim()) return;
    let body: string;
    let filename: string;
    let mime: string;
    if (kind === "txt") {
      body = transcript;
      filename = "transcript.txt";
      mime = "text/plain;charset=utf-8";
    } else if (kind === "srt") {
      body = toSrt(exportSegments());
      filename = "transcript.srt";
      mime = "application/x-subrip";
    } else {
      body = toVtt(exportSegments());
      filename = "transcript.vtt";
      mime = "text/vtt";
    }

    const bytes = new TextEncoder().encode(body);
    try {
      const { api: desktopApi } = await import("@/lib/api");
      await desktopApi.saveDownloadFile(filename, bytes);
      onToast({
        title: "Saved",
        body: filename,
        tone: "success",
        action: {
          label: "Open folder",
          onClick: () => {
            void desktopApi.openDownloadsFolder().catch(() => {});
          },
        },
      });
    } catch {
      // Browser preview / invoke unavailable — fall back to anchor download.
      const copy = bytes.buffer.slice(
        bytes.byteOffset,
        bytes.byteOffset + bytes.byteLength,
      );
      downloadBlob(copy, filename, mime);
      onToast({
        title: "Downloaded",
        body: filename,
        tone: "success",
      });
    }
  };

  const downloaded = Boolean(asr?.downloaded);
  const canRun =
    downloaded && source.kind !== "none" && !busy && !recording;
  const locked = busy || recording;

  return (
    <>
      <section className="flex min-h-0 flex-col rounded-[var(--radius-xl)] bg-[var(--color-surface)] p-4">
        {!downloaded ? (
          <div className="flex flex-1 flex-col items-center justify-center gap-4 px-6 text-center">
            <div className="flex h-14 w-14 items-center justify-center rounded-full bg-[var(--color-inset)] text-[var(--color-muted)]">
              <Waveform size={28} weight="duotone" />
            </div>
            <div className="max-w-md space-y-2">
              <h2 className="text-[18px] font-semibold tracking-tight text-[var(--color-fg)]">
                Speech to text
              </h2>
              <p className="text-[13px] leading-relaxed text-[var(--color-muted)]">
                Download a model to transcribe audio and video. Whisper Turbo is
                a good default.
              </p>
              {statusError ? (
                <p className="text-[12px] text-[var(--color-danger)]">{statusError}</p>
              ) : null}
            </div>
            <Button size="lg" onClick={onOpenAsrManager}>
              Choose model
            </Button>
          </div>
        ) : (
          <>
            <div className="mb-3 flex flex-wrap items-center gap-2">
              <span className="text-[13px] font-medium text-[var(--color-fg)]">
                Transcript
              </span>
              <div className="ml-auto flex flex-wrap gap-1.5">
                <Button
                  variant="ghost"
                  size="sm"
                  disabled={!transcript.trim() || busy}
                  onClick={() => void copyTranscript()}
                  icon={ClipboardText}
                >
                  Copy
                </Button>
                <Button
                  variant="ghost"
                  size="sm"
                  disabled={!transcript.trim() || busy}
                  onClick={() => void exportText("txt")}
                  icon={DownloadSimple}
                >
                  TXT
                </Button>
                <Button
                  variant="ghost"
                  size="sm"
                  disabled={!transcript.trim() || busy}
                  onClick={() => void exportText("srt")}
                  icon={DownloadSimple}
                >
                  SRT
                </Button>
                <Button
                  variant="ghost"
                  size="sm"
                  disabled={!transcript.trim() || busy}
                  onClick={() => void exportText("vtt")}
                  icon={DownloadSimple}
                >
                  VTT
                </Button>
                <Button
                  variant="ghost"
                  size="icon-sm"
                  disabled={!transcript.trim() || busy}
                  onClick={clearTranscript}
                  title="Clear transcript"
                  icon={Trash}
                />
              </div>
            </div>

            <textarea
              value={transcript}
              onChange={(e) => {
                if (busy) return;
                setTranscript(e.target.value);
              }}
              readOnly={busy}
              disabled={busy}
              spellCheck={false}
              aria-busy={busy}
              placeholder="Your transcript will appear here…"
              className={cn(
                "min-h-0 flex-1 resize-none bg-transparent p-2 text-[15px] leading-relaxed text-[var(--color-fg)] outline-none placeholder:text-[var(--color-faint)] select-text",
                busy && "cursor-not-allowed opacity-60",
              )}
              style={{ userSelect: "text", WebkitUserSelect: "text" }}
            />

            {error ? (
              <div className="mb-3 rounded-[12px] border border-[var(--color-danger)]/30 bg-[var(--color-danger)]/10 px-3 py-2 text-[12px] text-[var(--color-danger)] select-text">
                {error}
              </div>
            ) : null}

            <div className="shrink-0 space-y-3 rounded-[var(--radius-lg)] border border-[var(--color-border)] bg-[var(--color-inset)]/40 p-3.5">
              <div className="flex flex-wrap items-center gap-2">
                <label className="relative min-w-[140px] flex-1">
                  <span className="mb-1 block text-[11px] text-[var(--color-faint)]">
                    Language
                  </span>
                  <select
                    value={language}
                    disabled={locked}
                    onChange={(e) => setLanguage(e.target.value)}
                    className="w-full appearance-none rounded-full border border-[var(--color-border)] bg-[var(--color-surface-2)] py-2 pl-3 pr-8 text-[13px] text-[var(--color-fg)] outline-none disabled:cursor-not-allowed disabled:opacity-50"
                  >
                    <option value="">Auto-detect</option>
                    {(asr?.languages ?? []).map((l) => (
                      <option key={l.code} value={l.code}>
                        {l.label || l.name || l.code}
                      </option>
                    ))}
                  </select>
                </label>
                <label className="flex items-center gap-2 pt-5 text-[12px] text-[var(--color-muted)]">
                  <input
                    type="checkbox"
                    checked={timestamps}
                    disabled={locked}
                    onChange={(e) => setTimestamps(e.target.checked)}
                    className="accent-[var(--color-accent)]"
                  />
                  Timestamps
                </label>
                <div className="ml-auto min-w-0 pt-5 text-right text-[11px] text-[var(--color-faint)]">
                  {busy ? (
                    <span className="font-mono tabular-nums text-[var(--color-muted)]">
                      {(meta ?? "Transcribing…").replace(/\…$/, "")}… {elapsedSec}s
                    </span>
                  ) : meta ? (
                    <span className="font-mono tabular-nums" title={meta}>
                      {meta}
                    </span>
                  ) : (
                    "Ready"
                  )}
                </div>
              </div>

              {busy ? (
                <div
                  className="gen-dock-progress"
                  role="progressbar"
                  aria-label="Transcription progress"
                >
                  <div
                    className="gen-dock-progress-fill"
                    style={{ width: `${Math.min(88, 18 + elapsedSec * 4)}%` }}
                  />
                </div>
              ) : (
                <div className="h-px bg-[var(--color-border)]/80" />
              )}

              <div className="flex flex-wrap items-center gap-2">
                <Button
                  variant="secondary"
                  disabled={locked}
                  onClick={() => void startRecording()}
                  icon={Microphone}
                >
                  Record
                </Button>
                <Button
                  variant="secondary"
                  disabled={locked}
                  onClick={() => fileInputRef.current?.click()}
                  icon={UploadSimple}
                  title="Upload audio or video"
                >
                  Audio / video
                </Button>
                <input
                  ref={fileInputRef}
                  type="file"
                  accept={ACCEPT}
                  className="hidden"
                  onChange={onPickFile}
                />

                <div className="ml-auto flex items-center gap-2">
                  {busy ? (
                    <button
                      type="button"
                      className={cn(
                        "gen-dock-cancel inline-flex h-11 shrink-0 items-center justify-center gap-2 rounded-full px-6 text-[13px] font-semibold",
                        "hover:scale-[1.02] active:scale-[0.98]",
                      )}
                      onClick={cancelTranscribe}
                      title="Cancel transcription (Esc)"
                    >
                      <Stop size={18} weight="fill" />
                      Cancel
                    </button>
                  ) : (
                    <button
                      type="button"
                      className={cn(
                        "gen-dock-cta inline-flex h-11 shrink-0 items-center justify-center gap-2 rounded-full px-6 text-[13px] font-semibold",
                        "disabled:pointer-events-none disabled:opacity-40",
                        "hover:scale-[1.02] active:scale-[0.98]",
                      )}
                      disabled={!canRun}
                      onClick={() => void runTranscribe()}
                    >
                      <Waveform size={18} weight="fill" />
                      Transcribe
                    </button>
                  )}
                </div>
              </div>
            </div>
          </>
        )}
      </section>

      <div className="flex min-h-0 flex-col gap-3">
        <aside className="flex min-h-0 flex-1 flex-col rounded-[var(--radius-xl)] bg-[var(--color-surface)] p-4">
          <div className="mb-3 text-[13px] font-medium text-[var(--color-fg)]">
            Audio source
          </div>

          {recording ? (
            <div className="mb-4 rounded-[14px] border border-[var(--color-danger)]/35 bg-[var(--color-danger)]/10 px-3 py-3">
              <div className="flex items-center gap-2 text-[13px] font-medium text-[var(--color-danger)]">
                <span className="gen-pulse-dot !bg-[var(--color-danger)]" />
                Recording
              </div>
              <p className="mt-1 font-mono text-[12px] tabular-nums text-[var(--color-muted)]">
                {formatClock(recSec)}
              </p>
              <Button
                className="mt-3 w-full"
                variant="danger"
                onClick={stopRecording}
                icon={Stop}
              >
                Stop
              </Button>
            </div>
          ) : source.kind === "none" ? (
            <p className="mb-4 text-[12px] leading-relaxed text-[var(--color-faint)]">
              Record from your mic, upload audio or video (mp4, mov, mkv,
              webm…), or send a take from the Player.
            </p>
          ) : (
            <div
              className={cn(
                "mb-4 rounded-[14px] border border-[var(--color-border)] bg-[var(--color-inset)] px-3 py-3",
                busy && "opacity-60",
              )}
            >
              <div className="flex items-start gap-2">
                {source.kind === "file" && source.mediaKind === "video" ? (
                  <FileVideo
                    size={18}
                    className="mt-0.5 shrink-0 text-[var(--color-muted)]"
                  />
                ) : (
                  <FileAudio
                    size={18}
                    className="mt-0.5 shrink-0 text-[var(--color-muted)]"
                  />
                )}
                <div className="min-w-0 flex-1">
                  <div className="truncate text-[13px] font-medium text-[var(--color-fg)]">
                    {source.label}
                  </div>
                  <div className="mt-0.5 text-[11px] capitalize text-[var(--color-faint)]">
                    {source.kind === "take"
                      ? "Generated take"
                      : source.kind === "file"
                        ? source.mediaKind
                        : source.kind}
                    {source.kind === "file"
                      ? ` · ${formatBytes(source.file.size)}`
                      : ""}
                  </div>
                </div>
                <button
                  type="button"
                  disabled={locked}
                  onClick={clearSource}
                  className="text-[var(--color-faint)] hover:text-[var(--color-fg)] disabled:opacity-40"
                  title="Clear source"
                >
                  <Trash size={14} />
                </button>
              </div>
            </div>
          )}

          <div className="mb-2 text-[13px] font-medium text-[var(--color-fg)]">
            Segments
          </div>
          <div className="min-h-0 flex-1 space-y-1 overflow-auto pr-0.5">
            {busy ? (
              <div className="flex items-center gap-2 px-1 py-6 text-[12px] text-[var(--color-muted)]">
                <CircleNotch size={14} className="animate-spin" />
                Working…
              </div>
            ) : segments.length === 0 ? (
              <p className="px-1 text-[12px] text-[var(--color-faint)]">
                Enable timestamps to see timed segments after transcription.
              </p>
            ) : (
              segments.map((seg, i) => (
                <div
                  key={`${seg.start}-${i}`}
                  className="rounded-[12px] px-2.5 py-2 hover:bg-[var(--color-surface-2)]/70"
                >
                  <div className="font-mono text-[10px] tabular-nums text-[var(--color-faint)]">
                    {formatClock(seg.start)} – {formatClock(seg.end)}
                  </div>
                  <p className="mt-0.5 text-[12px] leading-snug text-[var(--color-fg)] select-text">
                    {seg.text}
                  </p>
                </div>
              ))
            )}
          </div>
        </aside>
      </div>
    </>
  );
}
