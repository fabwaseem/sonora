import { invoke } from "@tauri-apps/api/core";
import { emit, listen, type UnlistenFn } from "@tauri-apps/api/event";
import {
  isRegistered,
  register,
  unregister,
} from "@tauri-apps/plugin-global-shortcut";
import { apiFetch } from "@/lib/apiAccess";
import {
  isHallucinationDelta,
  languageForApp,
  readDictationPrefs,
  scrubDictationText,
  transcriptDelta,
  writeDictationPrefs,
  type DictationPrefs,
} from "@/lib/dictationPrefs";
import { boostPrompt, polishTranscript } from "@/lib/dictationPolish";
import {
  addHistoryEntry,
  countWords,
  notifyStoreChanged,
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
  private chunks: Float32Array[] = [];
  private sampleRate = 48000;
  private committed = "";
  private lastFull = "";
  private chunkTimer: number | null = null;
  private maxTimer: number | null = null;
  private transcribing = false;
  private pttHeld = false;
  private silenceSamples = 0;
  private spokeInUtterance = false;
  /** Language locked for this utterance (from prefs or first ASR detect). */
  private lockedLanguage: string | null = null;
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
  private sessionProcMs = 0;

  setBackendUrl(url: string) {
    this.backendUrl = url.replace(/\/$/, "");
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

  private setStatus(patch: Partial<DictationStatus>) {
    this.status = { ...this.status, ...patch };
    for (const fn of this.listeners) fn(this.status);
    void emit("dictation://status", this.status);
  }

  updatePrefs(next: DictationPrefs) {
    const modelChanged = next.model !== this.prefs.model;
    const micChanged =
      next.floatingMic !== this.prefs.floatingMic ||
      next.enabled !== this.prefs.enabled;
    const autostartChanged =
      next.startWithWindows !== this.prefs.startWithWindows;
    this.prefs = next;
    writeDictationPrefs(next);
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
        // Prefer OS truth on first read if user never set the pref explicitly
        // after install — keep prefs as source of truth and push to OS.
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
        await apiFetch(`${this.backendUrl}/api/asr/activate`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ name: this.prefs.model }),
        });
      }
      await apiFetch(`${this.backendUrl}/api/asr/warmup`, { method: "POST" });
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
      // Stay unregistered while the settings capture UI is active.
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
    this.sessionProcMs = 0;
    this.committed = "";
    this.lastFull = "";
    this.chunks = [];
    this.silenceSamples = 0;
    this.spokeInUtterance = false;
    this.speechFrames = 0;
    this.totalFrames = 0;

    try {
      const fg = await invoke<{ exe: string; title: string }>(
        "dictation_foreground_app",
      );
      this.sessionApp = (fg.exe || fg.title || "").slice(0, 80);
      this.lockedLanguage =
        languageForApp(fg.exe || "", this.prefs) || null;
    } catch {
      this.lockedLanguage = this.prefs.language?.trim() || null;
    }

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

    if (myGen !== this.gen) return;

    try {
      this.stream = await navigator.mediaDevices.getUserMedia({
        audio: {
          echoCancellation: true,
          noiseSuppression: true,
          autoGainControl: true,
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
      this.processor = this.audioCtx.createScriptProcessor(4096, 1, 1);
      // Dual-threshold VAD with hangover (WebRTC-style energy gate).
      const silenceSec =
        this.prefs.silenceTimeoutSec > 0
          ? this.prefs.silenceTimeoutSec
          : 0.75;
      const silenceNeed = Math.floor(this.sampleRate * silenceSec);
      const speechOn = this.prefs.vadEnabled ? 0.024 : 0.018;
      const speechOff = this.prefs.vadEnabled ? 0.014 : 0.012;
      let inSpeech = false;
      this.processor.onaudioprocess = (ev) => {
        if (myGen !== this.gen) return;
        const input = ev.inputBuffer.getChannelData(0);
        this.chunks.push(new Float32Array(input));
        let sum = 0;
        for (let i = 0; i < input.length; i++) sum += input[i]! * input[i]!;
        const rms = Math.sqrt(sum / input.length);
        this.setStatus({ level: Math.min(1, rms * 4) });

        this.totalFrames += 1;
        if (!inSpeech && rms >= speechOn) inSpeech = true;
        if (inSpeech && rms < speechOff) {
          /* stay in speech until hangover clears below */
        }
        if (rms >= (inSpeech ? speechOff : speechOn)) {
          this.speechFrames += 1;
          this.spokeInUtterance = true;
          this.silenceSamples = 0;
          inSpeech = true;
        } else {
          this.silenceSamples += input.length;
          if (this.silenceSamples >= silenceNeed) inSpeech = false;
          if (
            this.spokeInUtterance &&
            this.silenceSamples >= silenceNeed &&
            !this.transcribing
          ) {
            void this.sealUtterance(myGen);
          }
        }
      };
      source.connect(this.processor);
      const mute = this.audioCtx.createGain();
      mute.gain.value = 0;
      this.processor.connect(mute);
      mute.connect(this.audioCtx.destination);

      const tickMs = this.prefs.streamingPartials
        ? Math.max(900, Math.floor(this.prefs.chunkMs * 0.65))
        : this.prefs.chunkMs;
      this.chunkTimer = window.setInterval(() => {
        void this.tickTranscribe(false, myGen);
      }, tickMs);

      this.maxTimer = window.setTimeout(() => {
        void this.stop(true);
      }, this.prefs.maxSeconds * 1000);

      if (this.prefs.model) {
        void fetch(`${this.backendUrl}/api/asr/activate`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ name: this.prefs.model }),
        }).catch(() => undefined);
      }
    } catch (err) {
      this.setStatus({
        phase: "error",
        error:
          err instanceof Error
            ? err.message
            : "Microphone permission denied.",
      });
      await invoke("dictation_hide_overlay").catch(() => undefined);
    }
  }

  private concatChunks(): Float32Array {
    let len = 0;
    for (const c of this.chunks) len += c.length;
    const out = new Float32Array(len);
    let o = 0;
    for (const c of this.chunks) {
      out.set(c, o);
      o += c.length;
    }
    return out;
  }

  /** Trim leading/trailing near-silence so Whisper isn't fed empty edges. */
  private trimSilence(samples: Float32Array, thresh = 0.015): Float32Array {
    if (samples.length < 1600) return samples;
    let start = 0;
    let end = samples.length - 1;
    const win = 480; // ~10ms @ 48k; still fine @ 16k after downsample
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
    // Keep a tiny preroll so word onsets aren't clipped.
    start = Math.max(0, start - Math.floor(this.sampleRate * 0.12));
    end = Math.min(samples.length - 1, end + Math.floor(this.sampleRate * 0.08));
    if (end <= start) return samples;
    return samples.subarray(start, end + 1);
  }

  private speechRatio(): number {
    if (this.totalFrames <= 0) return 0;
    return this.speechFrames / this.totalFrames;
  }

  /** Final pass for the current phrase, then clear buffer for the next one. */
  private async sealUtterance(gen: number) {
    if (gen !== this.gen) return;
    if (!this.chunks.length || this.transcribing) return;
    if (this.spokeInUtterance) {
      await this.tickTranscribe(true, gen);
    }
    if (gen !== this.gen) return;
    this.chunks = [];
    this.lastFull = "";
    this.silenceSamples = 0;
    this.spokeInUtterance = false;
    this.speechFrames = 0;
    this.totalFrames = 0;
    this.setStatus({ partial: "" });
  }

  private async tickTranscribe(finalPass: boolean, gen: number) {
    if (gen !== this.gen) return;
    if (this.transcribing) return;
    if (!this.spokeInUtterance && !finalPass) return;
    const raw = this.concatChunks();
    const minSec = finalPass ? 0.28 : 0.55;
    if (raw.length < this.sampleRate * minSec) return;

    const ratio = this.speechRatio();
    // VAD gate: skip Whisper on silent mid-ticks to save GPU.
    if (this.prefs.vadEnabled) {
      if (!finalPass && ratio < 0.14) return;
      if (finalPass && ratio < 0.05) return;
    } else {
      if (!finalPass && ratio < 0.12) return;
      if (finalPass && ratio < 0.05) return;
    }

    this.transcribing = true;
    const t0 = performance.now();
    if (!finalPass) this.setStatus({ phase: "busy" });
    try {
      const trimmed = this.trimSilence(raw);
      const mono16 = downsample(trimmed, this.sampleRate, 16000);
      if (mono16.length < 16000 * 0.2) return;
      if (gen !== this.gen) return;

      const blob = encodeWav(mono16, 16000);
      const lang = this.lockedLanguage || this.prefs.language || "";
      const prompt = boostPrompt(this.dictionary.boostWords);
      const buildFd = () => {
        const fd = new FormData();
        fd.append("file", blob, "dictate.wav");
        if (lang) fd.append("language", lang);
        if (prompt) fd.append("prompt", prompt);
        return fd;
      };

      const useStream = this.prefs.streamingPartials;
      const data = useStream
        ? await this.dictateStream(buildFd, gen, ratio)
        : await this.dictateOnce(buildFd());
      if (gen !== this.gen) return;
      if (!data) return;
      if (data.language && !this.lockedLanguage) {
        this.lockedLanguage = data.language;
      }

      let text = polishTranscript((data.text ?? "").trim(), {
        removeFillers: this.prefs.removeFillers,
        spokenCommands: this.prefs.spokenCommands,
        autoPunctuation: this.prefs.autoPunctuation,
        autoCapitalize: this.prefs.autoCapitalize,
        dictionary: this.dictionary,
        speechRatio: ratio,
      });
      // Extra scrub for quiet soft hallucinations that polish may keep.
      text = scrubDictationText(text, ratio);
      if (!text) return;

      this.setStatus({ partial: text });
      const delta = transcriptDelta(this.lastFull, text);
      if (delta.trim() && !isHallucinationDelta(delta, ratio)) {
        this.muteHotkeyBriefly();
        await invoke("dictation_inject_text", {
          text: delta,
          method: this.prefs.injectMethod,
        });
        this.committed += delta;
        this.sessionInjected += delta;
      }
      if (text) this.lastFull = text;
      this.sessionProcMs += Math.max(0, Math.round(performance.now() - t0));
    } catch (err) {
      if (gen !== this.gen) return;
      const rawMsg = err instanceof Error ? err.message : String(err);
      const msg = /failed to fetch|networkerror|load failed/i.test(rawMsg)
        ? "Can't reach speech backend — is Sonora still running?"
        : rawMsg;
      this.setStatus({ error: msg });
    } finally {
      this.transcribing = false;
      if (
        gen === this.gen &&
        this.status.phase === "busy" &&
        this.stream
      ) {
        this.setStatus({ phase: "listening" });
      }
    }
  }

  private async dictateOnce(
    fd: FormData,
  ): Promise<{ text?: string; language?: string } | null> {
    const res = await apiFetch(`${this.backendUrl}/api/asr/dictate`, {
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
    return (await res.json()) as { text?: string; language?: string };
  }

  /** SSE token/prefix partials — updates overlay live, returns final text. */
  private async dictateStream(
    buildFd: () => FormData,
    gen: number,
    ratio: number,
  ): Promise<{ text?: string; language?: string } | null> {
    const res = await apiFetch(`${this.backendUrl}/api/asr/dictate/stream`, {
      method: "POST",
      body: buildFd(),
      headers: { Accept: "text/event-stream" },
    });
    if (!res.ok || !res.body) {
      // Fall back to single-shot if stream route is unavailable.
      return this.dictateOnce(buildFd());
    }

    const reader = res.body.getReader();
    const decoder = new TextDecoder();
    let buffer = "";
    let latest: { text?: string; language?: string } | null = null;

    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (gen !== this.gen) {
        try {
          await reader.cancel();
        } catch {
          /* ignore */
        }
        return null;
      }
      buffer += decoder.decode(value, { stream: true });
      const parts = buffer.split("\n\n");
      buffer = parts.pop() ?? "";
      for (const block of parts) {
        const line = block
          .split("\n")
          .find((l) => l.startsWith("data:"));
        if (!line) continue;
        const payload = line.slice(5).trim();
        if (!payload || payload === "[DONE]") continue;
        try {
          const evt = JSON.parse(payload) as {
            text?: string;
            language?: string;
            error?: string;
          };
          if (evt.error) throw new Error(evt.error);
          latest = { text: evt.text ?? "", language: evt.language };
          const preview = scrubDictationText(
            polishTranscript((evt.text ?? "").trim(), {
              removeFillers: this.prefs.removeFillers,
              spokenCommands: this.prefs.spokenCommands,
              autoPunctuation: this.prefs.autoPunctuation,
              autoCapitalize: this.prefs.autoCapitalize,
              dictionary: this.dictionary,
              speechRatio: ratio,
            }),
            ratio,
          );
          if (preview) this.setStatus({ partial: preview });
        } catch (e) {
          if (e instanceof SyntaxError) continue;
          throw e;
        }
      }
    }
    return latest;
  }

  async stop(injectFinal: boolean) {
    const myGen = this.gen;
    this.gen += 1; // invalidate in-flight ticks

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

    // Allow one final pass under a temporary gen token.
    if (injectFinal && this.chunks.length && this.spokeInUtterance) {
      this.gen = myGen;
      await this.tickTranscribe(true, myGen);
      this.gen = myGen + 1;
    }

    const durationMs = Math.max(0, Date.now() - (this.sessionStartedAt || Date.now()));
    const text = this.sessionInjected.trim() || this.committed.trim();
    const words = countWords(text);
    const hadError = !!this.status.error;

    if (text && words > 0) {
      addHistoryEntry({
        text,
        durationMs,
        words,
        wpm: durationMs > 0 ? Math.round(words / (durationMs / 60000)) : 0,
        app: this.sessionApp,
        engine: this.prefs.model || "asr",
        procMs: this.sessionProcMs,
        status: "injected",
      });
      notifyStoreChanged();
      this.setStatus({
        phase: "success",
        partial: "",
        level: 0,
        words,
        error: null,
      });
      this.muteHotkeyBriefly(400);
      this.flashTimer = window.setTimeout(() => {
        void invoke("dictation_hide_overlay").catch(() => undefined);
        this.setStatus({ phase: "idle", words: 0, partial: "", level: 0 });
      }, 1100);
    } else if (hadError) {
      await invoke("dictation_hide_overlay").catch(() => undefined);
      this.setStatus({
        phase: "error",
        partial: "",
        level: 0,
        error: this.status.error,
      });
      this.flashTimer = window.setTimeout(() => {
        this.setStatus({ phase: "idle", error: null });
      }, 2200);
    } else if (injectFinal) {
      this.setStatus({
        phase: "empty",
        partial: "No speech detected",
        level: 0,
        error: null,
      });
      this.flashTimer = window.setTimeout(() => {
        void invoke("dictation_hide_overlay").catch(() => undefined);
        this.setStatus({ phase: "idle", partial: "" });
      }, 900);
    } else {
      this.chunks = [];
      await invoke("dictation_hide_overlay").catch(() => undefined);
      this.setStatus({
        phase: "idle",
        partial: "",
        level: 0,
        error: null,
      });
    }

    this.chunks = [];
    this.sessionInjected = "";
    this.committed = "";
    this.sessionProcMs = 0;
  }
}

export const dictation = new DictationController();
