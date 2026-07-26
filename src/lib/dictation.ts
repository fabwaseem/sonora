import { invoke } from "@tauri-apps/api/core";
import { emit, listen, type UnlistenFn } from "@tauri-apps/api/event";
import {
  isRegistered,
  register,
  unregister,
} from "@tauri-apps/plugin-global-shortcut";
import { apiFetch } from "@/lib/apiAccess";
import {
  cleanupTranscript,
  extractContextWords,
} from "@/lib/dictationCleanup";
import { extractCorrections } from "@/lib/dictationCorrections";
import { matchesDictionaryPrompt } from "@/lib/dictationEchoFilter";
import {
  isHallucinationDelta,
  languageForApp,
  readDictationPrefs,
  scrubDictationText,
  writeDictationPrefs,
  type DictationPrefs,
} from "@/lib/dictationPrefs";
import { boostPrompt, polishTranscript } from "@/lib/dictationPolish";
import {
  createLanguageLockState,
  enforceLanguageScript,
  languageLabel,
  observeLanguage,
  outgoingLanguage,
  type LanguageLockState,
} from "@/lib/dictationLanguage";
import {
  parseVoiceCommands,
  segmentsHaveContent,
  segmentsTypedText,
  voiceCommandBoostWords,
  type VoiceSegment,
} from "@/lib/dictationVoiceCommands";
import { EnergyVad, PcmRingBuffer } from "@/lib/dictationRingBuffer";
import {
  createSpeechGateState,
  frameMetrics,
  recordSpeechWindow,
  speechGateDecision,
  type SpeechGateState,
} from "@/lib/dictationSpeechGate";
import {
  addHistoryEntry,
  countWords,
  learnReplacement,
  notifyStoreChanged,
  rankedBoostWords,
  readDictionary,
  type DictationDictionary,
} from "@/lib/dictationStore";

export type DictationPhase =
  | "idle"
  | "listening"
  | "busy"
  | "success"
  | "empty"
  | "error";

export type DictationStatus = {
  phase: DictationPhase;
  partial: string;
  error: string | null;
  level: number;
  /** Word count flash after a successful take */
  words?: number;
};

type StatusListener = (s: DictationStatus) => void;

function floatTo16BitPCM(float32: Float32Array): ArrayBuffer {
  const buf = new ArrayBuffer(float32.length * 2);
  const view = new DataView(buf);
  for (let i = 0; i < float32.length; i++) {
    const s = Math.max(-1, Math.min(1, float32[i]!));
    view.setInt16(i * 2, s < 0 ? s * 0x8000 : s * 0x7fff, true);
  }
  return buf;
}

function encodeWavBytes(samples: Float32Array, sampleRate: number): Uint8Array {
  const pcm = new Uint8Array(floatTo16BitPCM(samples));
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
  const out = new Uint8Array(44 + pcm.byteLength);
  out.set(new Uint8Array(header), 0);
  out.set(pcm, 44);
  return out;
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

class DictationController {
  private prefs: DictationPrefs = readDictationPrefs();
  private status: DictationStatus = {
    phase: "idle",
    partial: "",
    error: null,
    level: 0,
  };
  private listeners = new Set<StatusListener>();
  private backendUrl = "http://127.0.0.1:8880";
  private hotkeyRegistered: string | null = null;
  private hotkeyPaused = false;
  private unlistenTray: UnlistenFn | null = null;
  private stream: MediaStream | null = null;
  private audioCtx: AudioContext | null = null;
  private processor: ScriptProcessorNode | null = null;
  private ring: PcmRingBuffer | null = null;
  private vad: EnergyVad | null = null;
  private speechGate: SpeechGateState = createSpeechGateState();
  private sampleRate = 48000;
  private committed = "";
  private lastFull = "";
  private chunkTimer: number | null = null;
  private maxTimer: number | null = null;
  private transcribing = false;
  private pttHeld = false;
  private spokeInUtterance = false;
  /** Language locked for this utterance (from prefs or first ASR detect). */
  private lockedLanguage: string | null = null;
  /** Sticky auto-detect lock across takes (survives start/stop). */
  private langLock: LanguageLockState = createLanguageLockState();
  /** Running estimate of speech / total frames in current buffer. */
  private speechFrames = 0;
  private totalFrames = 0;
  /** Bumped on start/stop so stale ASR results are ignored. */
  private gen = 0;
  private sessionStartedAt = 0;
  private sessionInjected = "";
  private injectingUntil = 0;
  private dictionary: DictationDictionary = readDictionary();
  private flashTimer: number | null = null;
  private sessionApp = "";
  private sessionTitle = "";
  private sessionContextWords: string[] = [];
  private sessionProcMs = 0;
  /** Accumulated committed text across sealed utterances in one session. */
  private sessionPrefix = "";
  private learnTimer: number | null = null;
  private lastLowConfidence = false;
  /** Full-session PCM; we only ASR + inject when the hotkey ends the take. */
  private sessionChunks: Float32Array[] = [];
  /** While true, overlay stays frozen on Listening… (no partials/errors/levels). */
  private overlayFrozen = false;
  /** True when the take ran edit hotkeys (undo/select/…) even with no typed words. */
  private sessionDidEdit = false;

  setBackendUrl(url: string) {
    this.backendUrl = url.replace(/\/$/, "");
  }

  getBackendUrl() {
    return this.backendUrl;
  }

  /**
   * Resolve ASR HTTP URLs. In Vite/Tauri dev (port 1420) use the same-origin
   * `/api` proxy — WebView2 often flakes on cross-origin `127.0.0.1:8880`
   * fetches even when curl works ("Failed to fetch" → overlay error).
   */
  private asrUrl(path: string): string {
    const suffix = path.startsWith("/") ? path : `/${path}`;
    const apiPath = suffix.startsWith("/api/") ? suffix : `/api${suffix}`;
    try {
      if (typeof window !== "undefined" && window.location.port === "1420") {
        return apiPath;
      }
    } catch {
      /* ignore */
    }
    return `${this.backendUrl}${apiPath}`;
  }

  getPrefs() {
    return this.prefs;
  }

  getStatus() {
    return this.status;
  }

  subscribe(fn: StatusListener) {
    this.listeners.add(fn);
    fn(this.status);
    return () => {
      this.listeners.delete(fn);
    };
  }

  private setStatus(
    patch: Partial<DictationStatus>,
    opts?: { forceOverlay?: boolean },
  ) {
    this.status = { ...this.status, ...patch };
    for (const fn of this.listeners) fn(this.status);
    // Keep the floating bar static while the mic is open.
    if (this.overlayFrozen && !opts?.forceOverlay) return;
    void emit("dictation://status", this.status);
  }

  updatePrefs(next: DictationPrefs) {
    const modelChanged = next.model !== this.prefs.model;
    const langForcedChanged = next.language !== this.prefs.language;
    const micChanged =
      next.floatingMic !== this.prefs.floatingMic ||
      next.enabled !== this.prefs.enabled;
    const autostartChanged =
      next.startWithWindows !== this.prefs.startWithWindows;
    this.prefs = next;
    writeDictationPrefs(next);
    if (langForcedChanged) {
      // Reset sticky detect when the user changes the language picker.
      this.langLock = createLanguageLockState(
        next.language?.trim() || null,
      );
      this.lockedLanguage = this.langLock.forced;
    }
    void this.syncHotkey();
    void invoke("dictation_set_close_to_tray", {
      enabled: next.closeToTray,
    }).catch(() => undefined);
    if (autostartChanged) {
      void invoke("dictation_set_autostart", {
        enabled: next.startWithWindows,
      }).catch(() => undefined);
    }
    if (micChanged) {
      void this.syncFloatingMic();
    }
    if (modelChanged || next.enabled) {
      void this.warmupAsr();
    }
  }

  private micSync: Promise<void> | null = null;

  private async syncFloatingMic() {
    // Serialize calls so concurrent init/prefs never race-create two FABs.
    const prev = this.micSync;
    const next = (async () => {
      if (prev) await prev;
      try {
        if (this.prefs.floatingMic && this.prefs.enabled) {
          await invoke("dictation_show_mic");
        } else {
          await invoke("dictation_hide_mic");
        }
      } catch {
        /* optional */
      }
    })();
    this.micSync = next;
    await next;
    if (this.micSync === next) this.micSync = null;
  }

  /** Sync registry autostart + floating mic after boot. */
  async syncOsFeatures() {
    try {
      const on = await invoke<boolean>("dictation_get_autostart");
      if (on !== this.prefs.startWithWindows) {
        await invoke("dictation_set_autostart", {
          enabled: this.prefs.startWithWindows,
        });
      }
    } catch {
      /* ignore */
    }
    await this.syncFloatingMic();
  }

  /** Reload boost words / replacements after dictionary edits. */
  refreshDictionary() {
    this.dictionary = readDictionary();
  }

  private muteHotkeyBriefly(ms = 280) {
    this.injectingUntil = Date.now() + ms;
  }

  private hotkeyMuted(): boolean {
    return Date.now() < this.injectingUntil;
  }

  async init() {
    this.prefs = readDictationPrefs();
    this.langLock = createLanguageLockState(this.prefs.language?.trim() || null);
    this.lockedLanguage = this.langLock.forced;
    await this.syncHotkey();
    this.unlistenTray = await listen("dictation://toggle", () => {
      void this.toggle();
    });
    void listen("dictation://mic-hide", () => {
      this.updatePrefs({ ...this.prefs, floatingMic: false });
    });
    void listen("dictation://open-main", () => {
      void (async () => {
        try {
          const { getCurrentWindow } = await import("@tauri-apps/api/window");
          const w = getCurrentWindow();
          await w.unminimize();
          await w.show();
          await w.setFocus();
        } catch {
          /* ignore */
        }
      })();
    });
    void this.syncOsFeatures();
    // Prefetch Whisper so the first take isn't a cold load.
    void this.warmupAsr();
  }

  /** Activate preferred model (if set) and load weights into memory. */
  async warmupAsr() {
    try {
      if (this.prefs.model) {
        await apiFetch(this.asrUrl("/asr/activate"), {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ name: this.prefs.model }),
        });
      }
      await apiFetch(this.asrUrl("/asr/warmup"), { method: "POST" });
    } catch {
      /* backend may still be booting — first dictate will load */
    }
  }

  async dispose() {
    await this.stop(false);
    try {
      await invoke("dictation_hide_mic");
    } catch {
      /* ignore */
    }
    if (this.hotkeyRegistered) {
      try {
        await unregister(this.hotkeyRegistered);
      } catch {
        /* ignore */
      }
      this.hotkeyRegistered = null;
    }
    this.unlistenTray?.();
    this.unlistenTray = null;
  }

  async syncHotkey() {
    if (this.hotkeyPaused) {
      if (this.hotkeyRegistered) {
        try {
          await unregister(this.hotkeyRegistered);
        } catch {
          /* ignore */
        }
        this.hotkeyRegistered = null;
      }
      return;
    }
    if (this.hotkeyRegistered) {
      try {
        await unregister(this.hotkeyRegistered);
      } catch {
        /* ignore */
      }
      this.hotkeyRegistered = null;
    }
    if (!this.prefs.enabled || !this.prefs.hotkey) return;
    try {
      if (await isRegistered(this.prefs.hotkey)) {
        await unregister(this.prefs.hotkey);
      }
    } catch {
      /* ignore */
    }
    try {
      await register(this.prefs.hotkey, (e) => {
        if (this.hotkeyMuted()) return;
        if (this.prefs.mode === "ptt") {
          if (e.state === "Pressed" && !this.pttHeld) {
            this.pttHeld = true;
            void this.start();
          } else if (e.state === "Released" && this.pttHeld) {
            this.pttHeld = false;
            void this.stop(true);
          }
          return;
        }
        if (e.state === "Pressed") void this.toggle();
      });
      this.hotkeyRegistered = this.prefs.hotkey;
    } catch (err) {
      this.setStatus({
        error: err instanceof Error ? err.message : String(err),
      });
    }
  }

  /** Temporarily unregister so capture UI can bind keys without firing dictation. */
  async setHotkeyCaptureActive(active: boolean) {
    this.hotkeyPaused = active;
    await this.syncHotkey();
  }

  async toggle() {
    if (this.status.phase === "listening" || this.status.phase === "busy") {
      await this.stop(true);
    } else {
      await this.start();
    }
  }

  private knownWords(): string[] {
    const ranked = rankedBoostWords(this.dictionary);
    const ctx = this.prefs.contextInjection ? this.sessionContextWords : [];
    return [...ranked, ...ctx];
  }

  async start() {
    if (this.status.phase === "listening" || this.status.phase === "busy") {
      return;
    }
    if (!this.prefs.enabled) {
      this.setStatus({ error: "Dictation is disabled." });
      return;
    }

    if (this.prefs.requireTextFocus) {
      try {
        const info = await invoke<{ hasTextFocus: boolean }>(
          "dictation_focus_info",
        );
        if (!info.hasTextFocus) {
          this.setStatus({
            phase: "error",
            error: "Click into a text field first, then press the hotkey.",
          });
          window.setTimeout(() => {
            if (this.status.phase === "error") {
              this.setStatus({ phase: "idle", error: null });
            }
          }, 2200);
          return;
        }
      } catch {
        /* allow if check fails */
      }
    }

    if (this.flashTimer != null) {
      window.clearTimeout(this.flashTimer);
      this.flashTimer = null;
    }
    this.gen += 1;
    const myGen = this.gen;
    this.dictionary = readDictionary();
    this.sessionStartedAt = Date.now();
    this.sessionInjected = "";
    this.sessionApp = "";
    this.sessionTitle = "";
    this.sessionContextWords = [];
    this.sessionProcMs = 0;
    this.sessionPrefix = "";
    this.committed = "";
    this.lastFull = "";
    this.sessionDidEdit = false;
    this.spokeInUtterance = false;
    this.speechFrames = 0;
    this.totalFrames = 0;
    this.speechGate = createSpeechGateState();

    try {
      const fg = await invoke<{ exe: string; title: string }>(
        "dictation_foreground_app",
      );
      this.sessionApp = (fg.exe || "").slice(0, 80);
      this.sessionTitle = (fg.title || "").slice(0, 160);
      const appLang = languageForApp(fg.exe || "", this.prefs).trim();
      const forced = (appLang || this.prefs.language || "").trim();
      if (forced) {
        this.langLock = createLanguageLockState(forced);
      } else if (!this.langLock.forced && !this.langLock.sticky) {
        this.langLock = createLanguageLockState(null);
      } else {
        // Keep sticky auto-detect; clear only a stale forced code.
        this.langLock = {
          ...this.langLock,
          forced: null,
        };
      }
      this.lockedLanguage =
        outgoingLanguage(this.langLock, this.prefs.lockDetectedLanguage) ||
        null;
      if (this.prefs.contextInjection) {
        this.sessionContextWords = extractContextWords(
          this.sessionTitle,
          this.sessionApp,
        );
      }
    } catch {
      const forced = (this.prefs.language || "").trim();
      if (forced) this.langLock = createLanguageLockState(forced);
      this.lockedLanguage =
        outgoingLanguage(this.langLock, this.prefs.lockDetectedLanguage) ||
        null;
    }

    this.sessionChunks = [];
    this.overlayFrozen = false;
    this.setStatus({
      phase: "listening",
      partial: "",
      error: null,
      level: 0,
      words: 0,
    });

    try {
      await invoke("dictation_show_overlay");
    } catch {
      /* overlay optional */
    }

    // Freeze after the initial Listening… paint — no partials/errors/levels.
    this.overlayFrozen = true;

    if (myGen !== this.gen) return;

    try {
      const proc = this.prefs.browserAudioProcessing;
      this.stream = await navigator.mediaDevices.getUserMedia({
        audio: {
          echoCancellation: proc,
          noiseSuppression: proc,
          autoGainControl: proc,
          channelCount: 1,
        },
      });
      if (myGen !== this.gen) {
        this.stream.getTracks().forEach((t) => t.stop());
        this.stream = null;
        return;
      }
      this.audioCtx = new AudioContext();
      this.sampleRate = this.audioCtx.sampleRate;
      const source = this.audioCtx.createMediaStreamSource(this.stream);

      const ringSec = Math.min(12, Math.max(2, this.prefs.ringBufferSec || 5));
      this.ring = new PcmRingBuffer(this.sampleRate, ringSec);

      // Silero-inspired timings: speech_start ≈ 120ms, speech_end ≈ 250ms.
      const silenceSec =
        this.prefs.silenceTimeoutSec > 0
          ? this.prefs.silenceTimeoutSec
          : 0.25;
      this.vad = new EnergyVad(this.sampleRate, {
        speechStartMs: 120,
        speechEndMs: Math.round(silenceSec * 1000),
        speechOn: this.prefs.vadEnabled ? 0.024 : 0.018,
        speechOff: this.prefs.vadEnabled ? 0.014 : 0.012,
      });

      // ~20ms-ish frames via ScriptProcessor 1024 @ 48k ≈ 21ms
      this.processor = this.audioCtx.createScriptProcessor(1024, 1, 1);
      this.processor.onaudioprocess = (ev) => {
        if (myGen !== this.gen) return;
        const input = ev.inputBuffer.getChannelData(0);
        const copy = new Float32Array(input);
        this.ring?.push(copy);
        this.sessionChunks.push(copy);

        const { rms, peak } = frameMetrics(copy);
        // Track speech for the final commit only — do not touch the overlay.
        recordSpeechWindow(this.speechGate, rms, peak);

        this.totalFrames += 1;
        const { speechFrame } = this.vad!.push(copy.length, rms);
        if (speechFrame) {
          this.speechFrames += 1;
          this.spokeInUtterance = true;
        }
      };
      source.connect(this.processor);
      const mute = this.audioCtx.createGain();
      mute.gain.value = 0;
      this.processor.connect(mute);
      mute.connect(this.audioCtx.destination);

      // No mid-session ASR. Hold = inject on key-up; push = inject on 2nd press.
      this.maxTimer = window.setTimeout(() => {
        void this.stop(true);
      }, this.prefs.maxSeconds * 1000);

      if (this.prefs.model) {
        void apiFetch(this.asrUrl("/asr/activate"), {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ name: this.prefs.model }),
        }).catch(() => undefined);
      }
    } catch (err) {
      this.overlayFrozen = false;
      this.setStatus(
        {
          phase: "error",
          error:
            err instanceof Error
              ? err.message
              : "Microphone permission denied.",
        },
        { forceOverlay: true },
      );
      await invoke("dictation_hide_overlay").catch(() => undefined);
    }
  }

  /** Trim leading/trailing near-silence; keep ~100ms pad (Silero speechPad). */
  private trimSilence(samples: Float32Array, thresh = 0.015): Float32Array {
    if (samples.length < 1600) return samples;
    let start = 0;
    let end = samples.length - 1;
    const win = Math.max(160, Math.floor(this.sampleRate * 0.02)); // ~20ms
    while (start + win < samples.length) {
      let s = 0;
      for (let i = 0; i < win; i++) s += samples[start + i]! * samples[start + i]!;
      if (Math.sqrt(s / win) >= thresh) break;
      start += win;
    }
    while (end - win > start) {
      let s = 0;
      for (let i = 0; i < win; i++) s += samples[end - i]! * samples[end - i]!;
      if (Math.sqrt(s / win) >= thresh) break;
      end -= win;
    }
    const pad = Math.floor(this.sampleRate * 0.1);
    start = Math.max(0, start - pad);
    end = Math.min(samples.length - 1, end + pad);
    if (end <= start) return samples;
    return samples.subarray(start, end + 1);
  }

  private speechRatio(): number {
    if (this.totalFrames <= 0) return 0;
    return this.speechFrames / this.totalFrames;
  }

  private async executeVoiceSegments(
    segments: VoiceSegment[],
  ): Promise<{ typed: string; didEdit: boolean }> {
    let didEdit = false;
    const sleep = (ms: number) =>
      new Promise<void>((r) => window.setTimeout(r, ms));

    for (const seg of segments) {
      if (seg.kind === "text") {
        if (!seg.text) continue;
        await invoke("dictation_inject_text", {
          text: seg.text,
          method: this.prefs.injectMethod,
        });
        await sleep(20);
        continue;
      }
      for (const chord of seg.chords) {
        await invoke("dictation_send_hotkey", { chord });
        didEdit = true;
        await sleep(35);
      }
    }
    return { typed: segmentsTypedText(segments), didEdit };
  }

  private languageHintsCsv(): string | null {
    const hints = (this.prefs.autoLanguageHints || [])
      .map((h) => h.trim().toLowerCase())
      .filter(Boolean);
    // Only send hints when auto-detecting (no forced language).
    if (this.lockedLanguage) return null;
    return hints.length ? hints.join(",") : null;
  }

  private async dictateViaRust(
    wavBytes: Uint8Array,
    lang: string,
    prompt: string,
  ): Promise<{
    text?: string;
    language?: string;
    confidence?: number | null;
    low_confidence?: boolean;
    language_confidence?: number | null;
  } | null> {
    try {
      const data = await invoke<{
        text?: string;
        language?: string;
        confidence?: number | null;
        low_confidence?: boolean;
        language_confidence?: number | null;
      }>("dictation_asr_dictate", {
        backendUrl: this.backendUrl,
        wavBytes: Array.from(wavBytes),
        language: lang || null,
        prompt: prompt || null,
        sileroVad: this.prefs.sileroVad,
        denoise: this.prefs.deepFilterDenoise,
        languageHints: this.languageHintsCsv(),
      });
      return data ?? null;
    } catch (err) {
      // Older builds without the command — caller falls back to fetch.
      const msg = err instanceof Error ? err.message : String(err);
      if (/not allowed|unknown command|command.*not found/i.test(msg)) {
        return null;
      }
      throw err instanceof Error ? err : new Error(msg);
    }
  }

  private async dictateOnce(fd: FormData): Promise<{
    text?: string;
    language?: string;
    confidence?: number | null;
    low_confidence?: boolean;
    language_confidence?: number | null;
  } | null> {
    const hints = this.languageHintsCsv();
    if (hints) fd.append("language_hints", hints);
    const res = await apiFetch(this.asrUrl("/asr/dictate"), {
      method: "POST",
      body: fd,
    });
    if (!res.ok) {
      let msg = `Dictate failed (${res.status})`;
      try {
        const body = await res.text();
        const parsed = JSON.parse(body) as { detail?: string };
        if (parsed.detail) msg = parsed.detail;
        else if (body.trim()) msg = body.slice(0, 200);
      } catch {
        /* keep default */
      }
      throw new Error(msg);
    }
    return (await res.json()) as {
      text?: string;
      language?: string;
      confidence?: number | null;
      low_confidence?: boolean;
      language_confidence?: number | null;
    };
  }

  async stop(injectFinal: boolean) {
    const myGen = this.gen;
    this.gen += 1; // invalidate in-flight audio callbacks

    if (this.chunkTimer != null) {
      window.clearInterval(this.chunkTimer);
      this.chunkTimer = null;
    }
    if (this.maxTimer != null) {
      window.clearTimeout(this.maxTimer);
      this.maxTimer = null;
    }
    this.processor?.disconnect();
    this.processor = null;
    this.stream?.getTracks().forEach((t) => t.stop());
    this.stream = null;
    if (this.audioCtx) {
      void this.audioCtx.close();
      this.audioCtx = null;
    }

    const sessionAudio = this.concatSessionPcm();
    this.sessionChunks = [];
    this.overlayFrozen = false;

    // Hold-to-record: commit on key-up. Push-to-record: commit on 2nd press.
    if (injectFinal && this.spokeInUtterance && sessionAudio.length > 0) {
      this.setStatus(
        { phase: "busy", partial: "", error: null, level: 0 },
        { forceOverlay: true },
      );
      this.gen = myGen;
      await this.commitSessionAudio(sessionAudio, myGen);
      this.gen = myGen + 1;
    }

    const durationMs = Math.max(0, Date.now() - (this.sessionStartedAt || Date.now()));
    const text = this.sessionInjected.trim() || this.committed.trim();
    const words = countWords(text);
    const hadError = !!this.status.error;
    const didEdit = this.sessionDidEdit;

    if (didEdit || text.length > 0) {
      if (words > 0) {
        addHistoryEntry({
          text,
          durationMs,
          words,
          wpm: durationMs > 0 ? Math.round(words / (durationMs / 60000)) : 0,
          app: this.sessionApp || this.sessionTitle,
          engine: this.prefs.model || "asr",
          procMs: this.sessionProcMs,
          status: "injected",
        });
        notifyStoreChanged();
        if (this.prefs.autoLearn) {
          this.scheduleAutoLearn(text);
        }
      }
      this.setStatus(
        {
          phase: "success",
          partial: "",
          level: 0,
          words,
          error: null,
        },
        { forceOverlay: true },
      );
      this.muteHotkeyBriefly(400);
      this.flashTimer = window.setTimeout(() => {
        void invoke("dictation_hide_overlay").catch(() => undefined);
        this.setStatus(
          { phase: "idle", words: 0, partial: "", level: 0 },
          { forceOverlay: true },
        );
      }, 1100);
    } else if (hadError) {
      await invoke("dictation_hide_overlay").catch(() => undefined);
      this.setStatus(
        {
          phase: "error",
          partial: "",
          level: 0,
          error: this.status.error,
        },
        { forceOverlay: true },
      );
      this.flashTimer = window.setTimeout(() => {
        this.setStatus({ phase: "idle", error: null }, { forceOverlay: true });
      }, 2200);
    } else if (injectFinal) {
      this.setStatus(
        {
          phase: "empty",
          partial: "No speech detected",
          level: 0,
          error: null,
        },
        { forceOverlay: true },
      );
      this.flashTimer = window.setTimeout(() => {
        void invoke("dictation_hide_overlay").catch(() => undefined);
        this.setStatus({ phase: "idle", partial: "" }, { forceOverlay: true });
      }, 900);
    } else {
      this.ring?.clear();
      await invoke("dictation_hide_overlay").catch(() => undefined);
      this.setStatus(
        {
          phase: "idle",
          partial: "",
          level: 0,
          error: null,
        },
        { forceOverlay: true },
      );
    }

    this.ring?.clear();
    this.ring = null;
    this.vad = null;
    this.sessionInjected = "";
    this.committed = "";
    this.sessionPrefix = "";
    this.sessionProcMs = 0;
    this.sessionContextWords = [];
    this.sessionChunks = [];
    this.sessionDidEdit = false;
    this.overlayFrozen = false;
  }

  private concatSessionPcm(): Float32Array {
    const chunks = this.sessionChunks;
    if (!chunks.length) return new Float32Array(0);
    let total = 0;
    for (const c of chunks) total += c.length;
    const out = new Float32Array(total);
    let off = 0;
    for (const c of chunks) {
      out.set(c, off);
      off += c.length;
    }
    return out;
  }

  /** One-shot ASR + inject after the hotkey ends the take. */
  private async commitSessionAudio(raw: Float32Array, gen: number) {
    if (gen !== this.gen) return;
    if (this.transcribing) return;
    this.transcribing = true;
    const t0 = performance.now();
    try {
      const trimmed = this.trimSilence(raw);
      // Backend dictate caps ~30s — keep the newest window.
      const maxSamples = this.sampleRate * 30;
      const windowed =
        trimmed.length > maxSamples
          ? trimmed.subarray(trimmed.length - maxSamples)
          : trimmed;
      const mono16 = downsample(windowed, this.sampleRate, 16000);
      if (mono16.length < 16000 * 0.18) return;
      if (gen !== this.gen) return;

      const ratio = this.speechRatio();
      const gate = speechGateDecision(this.speechGate);
      if (this.prefs.vadEnabled && (ratio < 0.05 || gate.skip)) return;

      const wavBytes = encodeWavBytes(mono16, 16000);
      const lang = outgoingLanguage(
        this.langLock,
        this.prefs.lockDetectedLanguage,
      );
      this.lockedLanguage = lang || null;
      const boost = this.prefs.spokenCommands
        ? [...this.knownWords(), ...voiceCommandBoostWords()]
        : this.knownWords();
      const prompt = boostPrompt(boost);

      let data = await this.dictateViaRust(wavBytes, lang, prompt);
      if (!data) {
        const blob = new Blob([wavBytes], { type: "audio/wav" });
        const fd = new FormData();
        fd.append("file", blob, "dictate.wav");
        if (lang) fd.append("language", lang);
        if (prompt) fd.append("prompt", prompt);
        fd.append("silero_vad", this.prefs.sileroVad ? "true" : "false");
        fd.append(
          "denoise",
          this.prefs.deepFilterDenoise ? "true" : "false",
        );
        data = await this.dictateOnce(fd);
      }
      if (gen !== this.gen || !data) return;

      if (data.language) {
        this.langLock = observeLanguage(
          this.langLock,
          {
            code: data.language,
            confidence:
              typeof data.language_confidence === "number"
                ? data.language_confidence
                : null,
          },
          {
            lockEnabled: this.prefs.lockDetectedLanguage,
            preferred: this.prefs.autoLanguageHints,
          },
        );
        this.lockedLanguage =
          outgoingLanguage(this.langLock, this.prefs.lockDetectedLanguage) ||
          data.language;
        console.info(
          "[dictation] language",
          languageLabel(this.lockedLanguage || data.language),
          "conf=",
          data.language_confidence ?? "n/a",
          "sticky=",
          this.langLock.sticky,
        );
      }

      const floor = this.prefs.confidenceThreshold || 0.72;
      const conf =
        typeof data.confidence === "number" ? data.confidence : null;
      this.lastLowConfidence =
        Boolean(data.low_confidence) ||
        (conf != null && conf < floor);

      // Polish text first; voice-command parsing runs after (handles undo/select/…).
      let text = polishTranscript((data.text ?? "").trim(), {
        removeFillers: this.prefs.removeFillers,
        spokenCommands: false,
        autoPunctuation:
          this.prefs.autoPunctuation && !this.prefs.spokenCommands,
        autoCapitalize: this.prefs.autoCapitalize,
        dictionary: this.dictionary,
        speechRatio: ratio,
      });
      text = scrubDictationText(text, ratio);
      const enforceLang = this.lockedLanguage || data.language || "";
      if (enforceLang) {
        text = enforceLanguageScript(text, enforceLang, {
          keepLatinCommands: this.prefs.spokenCommands,
          commandPhrases: voiceCommandBoostWords().flatMap((p) =>
            p.split(/\s+/),
          ),
        });
      }
      if (!text) return;
      if (prompt && matchesDictionaryPrompt(text, prompt)) return;

      const wantCleanup =
        this.prefs.llmCleanup ||
        (this.prefs.cleanupOnLowConfidence && this.lastLowConfidence);
      if (wantCleanup) {
        const cleaned = await cleanupTranscript(
          {
            transcript: text,
            language: this.lockedLanguage || lang || data.language || undefined,
            app: this.sessionApp || undefined,
            title: this.sessionTitle || undefined,
            knownWords: this.knownWords(),
            tone: /code|cursor|vscode|devenv/i.test(
              `${this.sessionApp} ${this.sessionTitle}`,
            )
              ? "coding"
              : undefined,
          },
          {
            enabled: true,
            backendUrl:
              typeof window !== "undefined" && window.location.port === "1420"
                ? ""
                : this.backendUrl,
            ollamaUrl: this.prefs.ollamaUrl,
            model: this.prefs.ollamaModel,
          },
        );
        if (cleaned.text) {
          text = polishTranscript(cleaned.text, {
            removeFillers: false,
            spokenCommands: false,
            autoPunctuation: false,
            autoCapitalize: this.prefs.autoCapitalize,
            dictionary: this.dictionary,
            speechRatio: ratio,
          });
        }
      }

      if (!text.trim() || isHallucinationDelta(text, ratio)) return;

      this.muteHotkeyBriefly(600);
      let typed = text;
      if (this.prefs.spokenCommands) {
        const segments = parseVoiceCommands(text);
        if (!segmentsHaveContent(segments)) return;
        const result = await this.executeVoiceSegments(segments);
        typed = result.typed;
        this.sessionDidEdit = result.didEdit;
        if (!typed.trim() && !result.didEdit) return;
      } else {
        await invoke("dictation_inject_text", {
          text,
          method: this.prefs.injectMethod,
        });
      }
      this.committed = typed;
      this.sessionInjected = typed;
      this.lastFull = typed;
      this.sessionProcMs += Math.max(0, Math.round(performance.now() - t0));
    } catch (err) {
      if (gen !== this.gen) return;
      const rawMsg = err instanceof Error ? err.message : String(err);
      console.error("[dictation]", rawMsg, err);
      let msg = rawMsg;
      if (/failed to fetch|networkerror|load failed|expected boundary/i.test(rawMsg)) {
        msg = "Can't reach speech backend";
      } else {
        msg = rawMsg
          .replace(/^(TypeError|RuntimeError):\s*/i, "")
          .replace(/\s+/g, " ")
          .trim();
      }
      this.setStatus({ error: msg }, { forceOverlay: true });
    } finally {
      this.transcribing = false;
    }
  }

  /**
   * OpenWhispr-style auto-learn: after inject, poll the focused field and
   * learn from→to corrections into the personal dictionary.
   */
  private scheduleAutoLearn(original: string) {
    if (this.learnTimer != null) {
      window.clearTimeout(this.learnTimer);
      this.learnTimer = null;
    }
    const injected = original.trim();
    if (!injected) return;
    // Settle paste, then watch briefly for user edits.
    this.learnTimer = window.setTimeout(() => {
      void this.watchFieldEdits(injected);
    }, 500);
  }

  private async watchFieldEdits(original: string) {
    const deadline = Date.now() + 12_000;
    let last = "";
    try {
      last = await invoke<string>("dictation_read_focused_text");
    } catch {
      return;
    }
    while (Date.now() < deadline) {
      await new Promise((r) => window.setTimeout(r, 1500));
      let current = "";
      try {
        current = await invoke<string>("dictation_read_focused_text");
      } catch {
        return;
      }
      if (!current || current === last) continue;
      last = current;
      const dict = readDictionary();
      const learned = extractCorrections(
        original,
        current,
        dict.boostWords,
      );
      if (!learned.length) continue;
      let next = dict;
      for (const { from, to } of learned) {
        next = learnReplacement(from, to, next);
      }
      this.dictionary = next;
      notifyStoreChanged();
      return;
    }
  }
}

export const dictation = new DictationController();
