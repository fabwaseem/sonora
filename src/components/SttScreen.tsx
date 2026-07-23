import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type ChangeEvent,
  type DragEvent,
} from "react";
import {
  CircleNotch,
  ClipboardText,
  DownloadSimple,
  FileAudio,
  FileVideo,
  Microphone,
  SpeakerHigh,
  Stop,
  Trash,
  UploadSimple,
  Users,
  Waveform,
} from "@phosphor-icons/react";
import { Button } from "@/components/ui/button";
import { Select } from "@/components/ui/select";
import { StudioFade } from "@/components/ui/studio-fade";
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
import { useSpeechFieldUi } from "@/lib/speechTypography";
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

const LIVE_TICK_MS = 1800;
const LIVE_MIN_SEC = 0.65;

function floatTo16BitPCM(float32: Float32Array): ArrayBuffer {
  const buf = new ArrayBuffer(float32.length * 2);
  const view = new DataView(buf);
  for (let i = 0; i < float32.length; i++) {
    const s = Math.max(-1, Math.min(1, float32[i]!));
    view.setInt16(i * 2, s < 0 ? s * 0x8000 : s * 0x7fff, true);
  }
  return buf;
}

function encodeWav(samples: Float32Array, sampleRate: number): Blob {
  const pcm = floatTo16BitPCM(samples);
  const header = new ArrayBuffer(44);
  const v = new DataView(header);
  const writeStr = (o: number, s: string) => {
    for (let i = 0; i < s.length; i++) v.setUint8(o + i, s.charCodeAt(i));
  };
  writeStr(0, "RIFF");
  v.setUint32(4, 36 + pcm.byteLength, true);
  writeStr(8, "WAVE");
  writeStr(12, "fmt ");
  v.setUint32(16, 16, true);
  v.setUint16(20, 1, true);
  v.setUint16(22, 1, true);
  v.setUint32(24, sampleRate, true);
  v.setUint32(28, sampleRate * 2, true);
  v.setUint16(32, 2, true);
  v.setUint16(34, 16, true);
  writeStr(36, "data");
  v.setUint32(40, pcm.byteLength, true);
  return new Blob([header, pcm], { type: "audio/wav" });
}

function downsample(
  input: Float32Array,
  inRate: number,
  outRate: number,
): Float32Array {
  if (inRate === outRate) return input;
  const ratio = inRate / outRate;
  const outLen = Math.floor(input.length / ratio);
  const out = new Float32Array(outLen);
  for (let i = 0; i < outLen; i++) {
    out[i] = input[Math.floor(i * ratio)] ?? 0;
  }
  return out;
}

function concatFloat32(chunks: Float32Array[]): Float32Array {
  let len = 0;
  for (const c of chunks) len += c.length;
  const out = new Float32Array(len);
  let o = 0;
  for (const c of chunks) {
    out.set(c, o);
    o += c.length;
  }
  return out;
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

function cueText(seg: AsrSegment): string {
  const body = seg.text.trim();
  const sp = (seg.speaker || "").trim();
  return sp ? `[${sp}] ${body}` : body;
}

function toSrt(segments: AsrSegment[]): string {
  return segments
    .map(
      (seg, i) =>
        `${i + 1}\n${formatSrtTime(seg.start)} --> ${formatSrtTime(seg.end)}\n${cueText(seg)}\n`,
    )
    .join("\n");
}

function toVtt(segments: AsrSegment[]): string {
  const body = segments
    .map(
      (seg) =>
        `${formatVttTime(seg.start)} --> ${formatVttTime(seg.end)}\n${cueText(seg)}\n`,
    )
    .join("\n");
  return `WEBVTT\n\n${body}`;
}

const SPEAKER_ACCENTS = [
  "var(--color-accent)",
  "var(--color-accent-2)",
  "var(--color-success)",
  "#c9852a",
  "#5b8def",
  "#b45ad4",
] as const;

function speakerAccent(label: string): string {
  const m = /Speaker\s+(\d+)/i.exec(label);
  const n = m ? parseInt(m[1], 10) : 0;
  return SPEAKER_ACCENTS[Math.abs(n) % SPEAKER_ACCENTS.length];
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
  const [detectedLanguage, setDetectedLanguage] = useState("");
  const [timestamps, setTimestamps] = useState(true);
  const [diarize, setDiarize] = useState(false);
  const [transcript, setTranscript] = useState("");
  const [segments, setSegments] = useState<AsrSegment[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [elapsedSec, setElapsedSec] = useState(0);
  const [recording, setRecording] = useState(false);
  const [recSec, setRecSec] = useState(0);

  const busyRef = useRef(false);
  const recordingRef = useRef(false);
  const requestIdRef = useRef(0);
  const abortRef = useRef<AbortController | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const audioCtxRef = useRef<AudioContext | null>(null);
  const processorRef = useRef<ScriptProcessorNode | null>(null);
  const pcmChunksRef = useRef<Float32Array[]>([]);
  const sampleRateRef = useRef(48000);
  const liveTimerRef = useRef<number | null>(null);
  const liveBusyRef = useRef(false);
  const liveGenRef = useRef(0);
  const languageRef = useRef(language);
  const timestampsRef = useRef(timestamps);
  const diarizeRef = useRef(diarize);
  const timerRef = useRef<number | null>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const recSecRef = useRef(0);

  languageRef.current = language;
  timestampsRef.current = timestamps;
  diarizeRef.current = diarize;

  const sttSpeech = useSpeechFieldUi({
    language,
    detected: detectedLanguage,
    text: transcript,
  });

  useEffect(() => {
    recordingRef.current = recording;
  }, [recording]);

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

  const teardownMic = useCallback(() => {
    if (liveTimerRef.current != null) {
      window.clearInterval(liveTimerRef.current);
      liveTimerRef.current = null;
    }
    if (timerRef.current != null) {
      window.clearInterval(timerRef.current);
      timerRef.current = null;
    }
    try {
      processorRef.current?.disconnect();
    } catch {
      /* ignore */
    }
    processorRef.current = null;
    void audioCtxRef.current?.close().catch(() => undefined);
    audioCtxRef.current = null;
    streamRef.current?.getTracks().forEach((t) => t.stop());
    streamRef.current = null;
  }, []);

  useEffect(() => {
    return () => {
      abortRef.current?.abort();
      liveGenRef.current += 1;
      teardownMic();
    };
  }, [teardownMic]);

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

  /** Pass `override` to start immediately with a new source (avoids waiting on setState). */
  const runTranscribe = useCallback(
    async (override?: AudioSource) => {
      if (busyRef.current) return;
      const snapSource = override ?? source;
      if (!override && recordingRef.current) return;

      if (asr === null) {
        // Status still loading (e.g. just opened STT from Recents) — don't open the model picker.
        return;
      }
      if (!asr.downloaded) {
        onOpenAsrManager();
        return;
      }
      if (snapSource.kind === "none") {
        setError(
          "Record or upload audio/video — transcription starts automatically.",
        );
        return;
      }

      if (override) {
        setSource(override);
      }

      const requestId = ++requestIdRef.current;
      const lang = language.trim() || null;
      const wantDiarize = diarize;
      const wantTs = wantDiarize ? true : timestamps;

      abortRef.current?.abort();
      const abort = new AbortController();
      abortRef.current = abort;

      busyRef.current = true;
      setBusy(true);
      setElapsedSec(0);
      setError(null);

      try {
        let result: AsrTranscribeResult;
        if (snapSource.kind === "take") {
          result = await client.transcribe({
            cacheHash: snapSource.cacheHash,
            language: lang,
            timestamps: wantTs,
            diarize: wantDiarize,
            signal: abort.signal,
          });
        } else if (snapSource.kind === "file") {
          result = await client.transcribe({
            file: snapSource.file,
            filename: snapSource.file.name,
            language: lang,
            timestamps: wantTs,
            diarize: wantDiarize,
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
            diarize: wantDiarize,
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
        setDetectedLanguage(result.language ?? "");
        void refreshStatus();
      } catch (e) {
        if (abort.signal.aborted || requestId !== requestIdRef.current) return;
        const msg = e instanceof Error ? e.message : String(e);
        const lower = msg.toLowerCase();
        if (lower.includes("abort") || lower.includes("cancel")) return;
        if (
          lower.includes("not downloaded") ||
          lower.includes("asr_unavailable")
        ) {
          onOpenAsrManager();
        }
        setError(msg);
      } finally {
        if (requestId === requestIdRef.current) {
          busyRef.current = false;
          setBusy(false);
          if (abortRef.current === abort) abortRef.current = null;
        }
      }
    },
    [
      asr,
      client,
      diarize,
      language,
      onOpenAsrManager,
      refreshStatus,
      source,
      timestamps,
    ],
  );

  const runTranscribeRef = useRef(runTranscribe);
  runTranscribeRef.current = runTranscribe;

  useEffect(() => {
    if (!pendingTake) return;
    if (busyRef.current || recordingRef.current) return;

    const next: AudioSource = {
      kind: "take",
      cacheHash: pendingTake.cacheHash,
      label: pendingTake.label,
    };
    setSource(next);
    setError(null);

    // Wait for ASR status before starting (screen just mounted when coming from Recents).
    if (asr === null) return;

    onConsumePendingTake();
    if (!asr.downloaded) {
      onOpenAsrManager();
      return;
    }
    void runTranscribeRef.current(next);
  }, [pendingTake, asr, onConsumePendingTake, onOpenAsrManager]);

  const liveTick = useCallback(
    async (gen: number, finalPass: boolean) => {
      if (gen !== liveGenRef.current) return;
      if (liveBusyRef.current) return;
      const chunks = pcmChunksRef.current;
      if (!chunks.length) return;
      const raw = concatFloat32(chunks);
      const sr = sampleRateRef.current;
      if (raw.length < sr * (finalPass ? 0.35 : LIVE_MIN_SEC)) return;

      liveBusyRef.current = true;
      try {
        const mono16 = downsample(raw, sr, 16000);
        if (mono16.length < 16000 * 0.25) return;
        if (gen !== liveGenRef.current) return;

        const wav = encodeWav(mono16, 16000);
        const lang = languageRef.current.trim() || null;
        const result = await client.transcribe({
          file: wav,
          filename: "live.wav",
          language: lang,
          timestamps: false,
        });
        if (gen !== liveGenRef.current) return;
        const text = (result.text ?? "").trim();
        if (text) {
          setTranscript(text);
          if (result.language) setDetectedLanguage(result.language);
          setError(null);
        }
      } catch (e) {
        if (gen !== liveGenRef.current) return;
        if (!finalPass) return;
        const msg = e instanceof Error ? e.message : String(e);
        if (!/abort|cancel/i.test(msg)) setError(msg);
      } finally {
        liveBusyRef.current = false;
      }
    },
    [client],
  );

  const stopRecording = useCallback(() => {
    if (!recordingRef.current) return;
    const gen = liveGenRef.current;
    recordingRef.current = false;
    setRecording(false);

    if (liveTimerRef.current != null) {
      window.clearInterval(liveTimerRef.current);
      liveTimerRef.current = null;
    }
    if (timerRef.current != null) {
      window.clearInterval(timerRef.current);
      timerRef.current = null;
    }

    try {
      processorRef.current?.disconnect();
    } catch {
      /* ignore */
    }
    processorRef.current = null;
    void audioCtxRef.current?.close().catch(() => undefined);
    audioCtxRef.current = null;
    streamRef.current?.getTracks().forEach((t) => t.stop());
    streamRef.current = null;

    const durationSec = Math.max(1, recSecRef.current || 1);
    const raw = concatFloat32(pcmChunksRef.current);
    const sr = sampleRateRef.current;

    void (async () => {
      // Final live pass with the full buffer (same gen so the check passes).
      liveBusyRef.current = false;
      await liveTick(gen, true);
      liveGenRef.current += 1;
      const finishGen = liveGenRef.current;

      let blob: Blob;
      if (raw.length > 0) {
        const mono16 = downsample(raw, sr, 16000);
        blob = encodeWav(mono16, 16000);
      } else {
        blob = new Blob([], { type: "audio/wav" });
      }

      const next: AudioSource = {
        kind: "recording",
        blob,
        label: `Recording · ${formatClock(durationSec)}`,
        durationSec,
      };
      setSource(next);
      pcmChunksRef.current = [];

      // Optional timed / speaker-labeled pass after live text is already on screen.
      if ((timestampsRef.current || diarizeRef.current) && blob.size > 44) {
        if (finishGen !== liveGenRef.current) return;
        await runTranscribeRef.current(next);
      }
    })();
  }, [liveTick]);

  const startRecording = async () => {
    if (busyRef.current || recording) return;
    if (asr !== null && !asr.downloaded) {
      onOpenAsrManager();
      return;
    }
    setError(null);
    setSegments([]);
    setTranscript("");
    setDetectedLanguage("");
    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        audio: {
          echoCancellation: true,
          noiseSuppression: true,
          channelCount: 1,
        },
      });
      streamRef.current = stream;
      const ctx = new AudioContext();
      audioCtxRef.current = ctx;
      sampleRateRef.current = ctx.sampleRate;
      pcmChunksRef.current = [];
      const sourceNode = ctx.createMediaStreamSource(stream);
      // ScriptProcessor is deprecated but widely supported in Tauri WebView2.
      const processor = ctx.createScriptProcessor(4096, 1, 1);
      processorRef.current = processor;
      processor.onaudioprocess = (ev) => {
        if (!recordingRef.current) return;
        const input = ev.inputBuffer.getChannelData(0);
        pcmChunksRef.current.push(new Float32Array(input));
      };
      sourceNode.connect(processor);
      const mute = ctx.createGain();
      mute.gain.value = 0;
      processor.connect(mute);
      mute.connect(ctx.destination);

      const myGen = ++liveGenRef.current;
      liveTimerRef.current = window.setInterval(() => {
        void liveTick(myGen, false);
      }, LIVE_TICK_MS);

      recordingRef.current = true;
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

      // First partial as soon as we have a bit of speech.
      window.setTimeout(() => {
        void liveTick(myGen, false);
      }, 900);
    } catch (e) {
      teardownMic();
      setError(
        e instanceof Error
          ? e.message
          : "Microphone access denied or unavailable",
      );
    }
  };

  const ingestFile = useCallback(
    (file: File) => {
      if (busyRef.current || recordingRef.current) return;

      const maxMb = asr?.maxUploadMb ?? 10240;
      const maxBytes = maxMb * 1024 * 1024;
      if (file.size > maxBytes) {
        setError(
          `${isVideoFile(file) ? "Video" : "File"} is ${formatBytes(file.size)}; limit is ${maxMb} MB.`,
        );
        return;
      }

      const mediaKind = isVideoFile(file) ? "video" : "audio";
      const next: AudioSource = {
        kind: "file",
        file,
        label: file.name,
        mediaKind,
      };
      setError(null);
      void runTranscribeRef.current(next);
    },
    [asr?.maxUploadMb],
  );

  const onPickFile = (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (!file) return;
    ingestFile(file);
  };

  const [dragOver, setDragOver] = useState(false);

  const onDropZoneDrag = (e: DragEvent) => {
    e.preventDefault();
    e.stopPropagation();
    if (busyRef.current || recordingRef.current) return;
    if (e.type === "dragenter" || e.type === "dragover") {
      setDragOver(true);
    } else if (e.type === "dragleave") {
      setDragOver(false);
    }
  };

  const onDropZoneDrop = (e: DragEvent) => {
    e.preventDefault();
    e.stopPropagation();
    setDragOver(false);
    if (busyRef.current || recordingRef.current) return;
    const file = e.dataTransfer.files?.[0];
    if (file) ingestFile(file);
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
    setDetectedLanguage("");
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

  const statusReady = asr !== null;
  const downloaded = Boolean(asr?.downloaded);
  const canRun =
    downloaded && source.kind !== "none" && !busy && !recording;
  const locked = busy || recording;

  const sourceKindLabel =
    source.kind === "take"
      ? "Generated take"
      : source.kind === "file"
        ? source.mediaKind === "video"
          ? "Video file"
          : "Audio file"
        : source.kind === "recording"
          ? "Recording"
          : null;

  const sourceMeta =
    source.kind === "file"
      ? formatBytes(source.file.size)
      : source.kind === "recording"
        ? formatClock(source.durationSec)
        : source.kind === "take"
          ? "From Recents"
          : null;

  return (
    <StudioFade
      id="stt"
      className="grid min-h-0 min-w-0 flex-1 grid-cols-[minmax(0,1fr)_300px] gap-3"
    >
      <section className="flex min-h-0 flex-col rounded-[var(--radius-xl)] bg-[var(--color-surface)] p-5">
        {!statusReady ? (
          <div className="flex flex-1 flex-col items-center justify-center gap-3 px-6 text-center">
            <CircleNotch
              size={22}
              className="animate-spin text-[var(--color-muted)]"
            />
            <p className="text-[13px] text-[var(--color-muted)]">
              Preparing speech to text…
            </p>
          </div>
        ) : !downloaded ? (
          <div className="flex flex-1 flex-col items-center justify-center gap-4 px-6 text-center">
            <div className="flex h-14 w-14 items-center justify-center rounded-[18px] bg-[var(--color-inset)] text-[var(--color-muted)] ring-1 ring-[var(--color-border)]">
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
                <p className="text-[12px] text-[var(--color-danger)]">
                  {statusError}
                </p>
              ) : null}
            </div>
            <Button size="lg" onClick={onOpenAsrManager}>
              Choose model
            </Button>
          </div>
        ) : (
          <>
            <header className="mb-4 flex flex-wrap items-start justify-between gap-3">
              <div className="min-w-0">
                <h1 className="text-[16px] font-semibold tracking-tight text-[var(--color-fg)]">
                  Transcript
                </h1>
                <p className="mt-0.5 text-[12px] text-[var(--color-muted)]">
                  Edit freely after transcription — export when ready.
                </p>
              </div>
              <div className="flex flex-wrap gap-1.5">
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
            </header>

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
              dir={sttSpeech.dir}
              lang={sttSpeech.lang}
              placeholder="Your transcript will appear here…"
              className={cn(
                "min-h-0 flex-1 resize-none rounded-[14px] bg-[var(--color-inset)] p-4 text-[15px] text-[var(--color-fg)] outline-none ring-1 ring-[var(--color-border)] placeholder:text-[var(--color-faint)] select-text",
                sttSpeech.className,
                busy && "cursor-not-allowed opacity-60",
              )}
              style={{
                userSelect: "text",
                WebkitUserSelect: "text",
                unicodeBidi: "plaintext",
              }}
            />

            {error ? (
              <div className="mt-3 rounded-[12px] border border-[var(--color-danger)]/30 bg-[var(--color-danger)]/10 px-3 py-2 text-[12px] text-[var(--color-danger)] select-text">
                {error}
              </div>
            ) : null}

            <div className="mt-4 shrink-0 space-y-3 rounded-[16px] border border-[var(--color-border)] bg-[var(--color-inset)]/50 p-3.5">
              <div className="flex flex-wrap items-end gap-2.5">
                <label className="relative min-w-[140px] flex-1">
                  <span className="mb-1.5 block text-[11px] font-medium text-[var(--color-faint)]">
                    Language
                  </span>
                  <Select
                    value={language}
                    disabled={locked}
                    shape="pill"
                    size="md"
                    onChange={setLanguage}
                    options={[
                      { value: "", label: "Auto-detect" },
                      ...(asr?.languages ?? []).map((l) => ({
                        value: l.code,
                        label: l.label || l.name || l.code,
                      })),
                    ]}
                  />
                </label>
                <button
                  type="button"
                  role="switch"
                  aria-checked={timestamps}
                  disabled={locked}
                  onClick={() =>
                    setTimestamps((v) => {
                      const next = !v;
                      if (!next) setDiarize(false);
                      return next;
                    })
                  }
                  className={cn(
                    "inline-flex h-10 shrink-0 items-center gap-2 rounded-full border px-3.5 text-[12px] font-medium transition-colors disabled:opacity-40",
                    timestamps
                      ? "border-[var(--color-accent)]/40 bg-[var(--color-accent-soft)] text-[var(--color-fg)]"
                      : "border-[var(--color-border)] bg-[var(--color-surface-2)] text-[var(--color-muted)] hover:text-[var(--color-fg)]",
                  )}
                >
                  <span
                    className={cn(
                      "h-1.5 w-1.5 rounded-full",
                      timestamps
                        ? "bg-[var(--color-accent)]"
                        : "bg-[var(--color-faint)]",
                    )}
                  />
                  Timestamps
                </button>
                <button
                  type="button"
                  role="switch"
                  aria-checked={diarize}
                  disabled={locked}
                  title={
                    asr?.diarization?.downloaded
                      ? "Label who spoke when (best with Whisper Large v3)"
                      : "Labels speakers (downloads ~360 MB embeddings on first use; best with Whisper Large v3)"
                  }
                  onClick={() =>
                    setDiarize((v) => {
                      const next = !v;
                      if (next) setTimestamps(true);
                      return next;
                    })
                  }
                  className={cn(
                    "inline-flex h-10 shrink-0 items-center gap-2 rounded-full border px-3.5 text-[12px] font-medium transition-colors disabled:opacity-40",
                    diarize
                      ? "border-[var(--color-accent)]/40 bg-[var(--color-accent-soft)] text-[var(--color-fg)]"
                      : "border-[var(--color-border)] bg-[var(--color-surface-2)] text-[var(--color-muted)] hover:text-[var(--color-fg)]",
                  )}
                >
                  <Users
                    size={14}
                    weight={diarize ? "fill" : "regular"}
                    className={diarize ? "text-[var(--color-accent)]" : undefined}
                  />
                  Speakers
                </button>
                {busy ? (
                  <button
                    type="button"
                    className={cn(
                      "gen-dock-cancel ml-auto inline-flex h-10 shrink-0 items-center justify-center gap-2 rounded-full px-5 text-[13px] font-semibold",
                      "hover:scale-[1.02] active:scale-[0.98]",
                    )}
                    onClick={cancelTranscribe}
                    title="Cancel transcription (Esc)"
                  >
                    <Stop size={16} weight="fill" />
                    Cancel
                  </button>
                ) : (
                  <button
                    type="button"
                    className={cn(
                      "gen-dock-cta ml-auto inline-flex h-10 shrink-0 items-center justify-center gap-2 rounded-full px-5 text-[13px] font-semibold",
                      "disabled:pointer-events-none disabled:opacity-40",
                      "hover:scale-[1.02] active:scale-[0.98]",
                    )}
                    disabled={!canRun}
                    onClick={() => void runTranscribe()}
                  >
                    <Waveform size={16} weight="fill" />
                    Run again
                  </button>
                )}
              </div>

              {busy ? (
                <div className="space-y-2">
                  <div
                    className="relative h-2 overflow-hidden rounded-full bg-[var(--color-inset)] ring-1 ring-[var(--color-border)]"
                    role="progressbar"
                    aria-label="Transcription progress"
                    aria-valuetext={formatClock(elapsedSec)}
                  >
                    <div
                      className="absolute inset-y-0 left-0 rounded-full bg-[linear-gradient(90deg,var(--color-accent),var(--color-accent-2))] transition-[width] duration-500 ease-out"
                      style={{
                        width: `${Math.min(92, 12 + elapsedSec * 3.2)}%`,
                      }}
                    />
                  </div>
                  <div className="flex items-center justify-between gap-3">
                    <p className="inline-flex items-center gap-1.5 text-[12px] text-[var(--color-muted)]">
                      <CircleNotch
                        size={12}
                        className="animate-spin text-[var(--color-accent)]"
                      />
                      Transcribing
                    </p>
                    <p className="font-mono text-[12px] font-medium tabular-nums tracking-tight text-[var(--color-fg)]">
                      {formatClock(elapsedSec)}
                    </p>
                  </div>
                </div>
              ) : null}
            </div>
          </>
        )}
      </section>

      <div className="flex min-h-0 flex-col gap-3">
        <aside className="flex min-h-0 flex-1 flex-col rounded-[var(--radius-xl)] bg-[var(--color-surface)] p-4">
          <div className="mb-3">
            <div className="text-[13px] font-medium text-[var(--color-fg)]">
              Source
            </div>
            <p className="mt-0.5 text-[11px] text-[var(--color-faint)]">
              Record or drop a file — live text while you speak.
            </p>
          </div>

          <input
            ref={fileInputRef}
            type="file"
            accept={ACCEPT}
            className="hidden"
            onChange={onPickFile}
          />

          {recording ? (
            <div className="mb-4 overflow-hidden rounded-[16px] border border-[var(--color-danger)]/35 bg-[var(--color-danger)]/10">
              <div className="flex flex-col items-center gap-3 px-4 py-6 text-center">
                <span className="gen-pulse-dot !h-3 !w-3 !bg-[var(--color-danger)]" />
                <div>
                  <div className="text-[13px] font-semibold text-[var(--color-danger)]">
                    Recording
                  </div>
                  <p className="mt-1 font-mono text-[22px] tabular-nums tracking-tight text-[var(--color-fg)]">
                    {formatClock(recSec)}
                  </p>
                </div>
                <Button
                  className="w-full max-w-[200px]"
                  variant="danger"
                  onClick={stopRecording}
                  icon={Stop}
                >
                  Stop
                </Button>
              </div>
            </div>
          ) : source.kind === "none" ? (
            <div className="mb-4 space-y-2.5">
              <button
                type="button"
                disabled={locked || !downloaded}
                onDragEnter={onDropZoneDrag}
                onDragOver={onDropZoneDrag}
                onDragLeave={onDropZoneDrag}
                onDrop={onDropZoneDrop}
                onClick={() => fileInputRef.current?.click()}
                className={cn(
                  "flex w-full flex-col items-center gap-2.5 rounded-[16px] border border-dashed px-4 py-7 text-center transition-colors disabled:pointer-events-none disabled:opacity-40",
                  dragOver
                    ? "border-[var(--color-accent)] bg-[var(--color-accent-soft)]"
                    : "border-[var(--color-border)] bg-[var(--color-inset)] hover:border-[var(--color-border-strong)] hover:bg-[var(--color-surface-2)]/60",
                )}
              >
                <span className="flex h-11 w-11 items-center justify-center rounded-full bg-[var(--color-surface)] ring-1 ring-[var(--color-border)]">
                  <UploadSimple
                    size={20}
                    className={
                      dragOver
                        ? "text-[var(--color-accent)]"
                        : "text-[var(--color-muted)]"
                    }
                  />
                </span>
                <span>
                  <span className="block text-[13px] font-medium text-[var(--color-fg)]">
                    {dragOver ? "Drop to upload" : "Drop audio or video"}
                  </span>
                  <span className="mt-0.5 block text-[11px] text-[var(--color-faint)]">
                    or click to browse · mp3, wav, mp4, mov…
                  </span>
                </span>
              </button>

              <button
                type="button"
                disabled={locked || !downloaded}
                onClick={() => void startRecording()}
                className="flex w-full items-center gap-3 rounded-[14px] border border-[var(--color-border)] bg-[var(--color-inset)] px-3.5 py-3 text-left transition-colors hover:border-[var(--color-border-strong)] hover:bg-[var(--color-surface-2)]/60 disabled:pointer-events-none disabled:opacity-40"
              >
                <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-[var(--color-accent-soft)] text-[var(--color-accent)]">
                  <Microphone size={16} weight="fill" />
                </span>
                <span className="min-w-0 flex-1">
                  <span className="block text-[13px] font-medium text-[var(--color-fg)]">
                    Record from mic
                  </span>
                  <span className="block text-[11px] text-[var(--color-faint)]">
                    Text appears live as you speak
                  </span>
                </span>
              </button>
            </div>
          ) : (
            <div
              className={cn(
                "mb-4 overflow-hidden rounded-[16px] border border-[var(--color-border)] bg-[var(--color-inset)]",
                busy && "opacity-70",
              )}
            >
              <div className="flex items-start gap-3 px-3.5 py-3.5">
                <span className="flex h-11 w-11 shrink-0 items-center justify-center rounded-[12px] bg-[var(--color-surface)] ring-1 ring-[var(--color-border)]">
                  {source.kind === "file" && source.mediaKind === "video" ? (
                    <FileVideo size={20} className="text-[var(--color-muted)]" />
                  ) : source.kind === "take" ? (
                    <SpeakerHigh
                      size={20}
                      className="text-[var(--color-muted)]"
                    />
                  ) : source.kind === "recording" ? (
                    <Microphone
                      size={20}
                      weight="fill"
                      className="text-[var(--color-muted)]"
                    />
                  ) : (
                    <FileAudio size={20} className="text-[var(--color-muted)]" />
                  )}
                </span>
                <div className="min-w-0 flex-1">
                  <div className="truncate text-[13px] font-medium text-[var(--color-fg)]">
                    {source.label}
                  </div>
                  <div className="mt-1 flex flex-wrap items-center gap-x-1.5 gap-y-0.5 text-[11px] text-[var(--color-faint)]">
                    <span>{sourceKindLabel}</span>
                    {sourceMeta ? (
                      <>
                        <span className="opacity-40">·</span>
                        <span className="font-mono tabular-nums">
                          {sourceMeta}
                        </span>
                      </>
                    ) : null}
                  </div>
                  {busy ? (
                    <div className="mt-2 inline-flex items-center gap-1.5 rounded-full bg-[var(--color-accent-soft)] px-2 py-0.5 text-[10px] font-medium text-[var(--color-accent)]">
                      <CircleNotch size={10} className="animate-spin" />
                      Transcribing
                    </div>
                  ) : (
                    <div className="mt-2 inline-flex items-center gap-1.5 rounded-full bg-[var(--color-success)]/15 px-2 py-0.5 text-[10px] font-medium text-[var(--color-success)]">
                      Ready
                    </div>
                  )}
                </div>
                <button
                  type="button"
                  disabled={locked}
                  onClick={clearSource}
                  className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-full text-[var(--color-faint)] transition-colors hover:bg-[var(--color-surface)] hover:text-[var(--color-fg)] disabled:opacity-40"
                  title="Clear source"
                >
                  <Trash size={14} />
                </button>
              </div>
              <div className="grid grid-cols-2 gap-px border-t border-[var(--color-border)] bg-[var(--color-border)]">
                <button
                  type="button"
                  disabled={locked || !downloaded}
                  onClick={() => fileInputRef.current?.click()}
                  className="flex items-center justify-center gap-1.5 bg-[var(--color-inset)] px-3 py-2.5 text-[12px] font-medium text-[var(--color-muted)] transition-colors hover:bg-[var(--color-surface-2)] hover:text-[var(--color-fg)] disabled:opacity-40"
                >
                  <UploadSimple size={14} />
                  Replace
                </button>
                <button
                  type="button"
                  disabled={locked || !downloaded}
                  onClick={() => void startRecording()}
                  className="flex items-center justify-center gap-1.5 bg-[var(--color-inset)] px-3 py-2.5 text-[12px] font-medium text-[var(--color-muted)] transition-colors hover:bg-[var(--color-surface-2)] hover:text-[var(--color-fg)] disabled:opacity-40"
                >
                  <Microphone size={14} />
                  Re-record
                </button>
              </div>
            </div>
          )}

          <div className="mb-2 flex items-baseline justify-between gap-2">
            <div className="text-[13px] font-medium text-[var(--color-fg)]">
              Segments
            </div>
            {segments.length > 0 ? (
              <span className="font-mono text-[11px] tabular-nums text-[var(--color-faint)]">
                {segments.length}
              </span>
            ) : null}
          </div>
          <div className="min-h-0 flex-1 space-y-1 overflow-auto pr-0.5">
            {busy ? (
              <div className="flex flex-col items-center justify-center gap-2 px-1 py-10 text-center">
                <CircleNotch
                  size={18}
                  className="animate-spin text-[var(--color-muted)]"
                />
                <p className="text-[12px] text-[var(--color-muted)]">
                  Building segments…
                </p>
              </div>
            ) : segments.length === 0 ? (
              <div className="rounded-[14px] border border-dashed border-[var(--color-border)] px-3 py-8 text-center">
                <p className="text-[12px] text-[var(--color-faint)]">
                  {timestamps || diarize
                    ? "Timed segments appear after transcription."
                    : "Turn on Timestamps (or Speakers) to get a timed segment list."}
                </p>
              </div>
            ) : (
              segments.map((seg, i) => (
                <div
                  key={`${seg.start}-${i}`}
                  className="rounded-[12px] px-2.5 py-2 transition-colors hover:bg-[var(--color-surface-2)]/70"
                >
                  <div className="flex flex-wrap items-center gap-1.5">
                    <div className="font-mono text-[10px] tabular-nums text-[var(--color-faint)]">
                      {formatClock(seg.start)} – {formatClock(seg.end)}
                    </div>
                    {seg.speaker ? (
                      <span
                        className="inline-flex items-center rounded-full px-1.5 py-0.5 text-[9px] font-semibold tracking-wide"
                        style={{
                          color: speakerAccent(seg.speaker),
                          background: `color-mix(in srgb, ${speakerAccent(seg.speaker)} 16%, transparent)`,
                        }}
                      >
                        {seg.speaker}
                      </span>
                    ) : null}
                  </div>
                  <p
                    className={cn(
                      "mt-0.5 text-[12px] text-[var(--color-fg)] select-text",
                      sttSpeech.className,
                    )}
                    dir={sttSpeech.dir}
                    lang={sttSpeech.lang}
                    style={{ unicodeBidi: "plaintext" }}
                  >
                    {seg.text}
                  </p>
                </div>
              ))
            )}
          </div>
        </aside>
      </div>
    </StudioFade>
  );
}
