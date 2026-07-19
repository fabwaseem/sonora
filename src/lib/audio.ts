/** Seekable WAV / PCM player built on Web Audio. */

let sharedCtx: AudioContext | null = null;

export function getAudioContext(): AudioContext {
  if (!sharedCtx || sharedCtx.state === "closed") {
    sharedCtx = new AudioContext();
  }
  return sharedCtx;
}

function getCtx(): AudioContext {
  return getAudioContext();
}

export async function decodeAudioData(
  data: ArrayBuffer,
  fallbackSampleRate = 24000,
): Promise<AudioBuffer> {
  const ctx = getCtx();
  try {
    return await ctx.decodeAudioData(data.slice(0));
  } catch {
    const samples = new Float32Array(data);
    const buffer = ctx.createBuffer(1, samples.length, fallbackSampleRate);
    buffer.copyToChannel(samples, 0);
    return buffer;
  }
}

export type WavPlayerListener = (state: {
  playing: boolean;
  currentTime: number;
  duration: number;
  volume: number;
  muted: boolean;
  ended: boolean;
}) => void;

/**
 * Buffer-based player with pause / resume / seek.
 * AudioBufferSourceNode is fire-and-forget, so pause = stop + remember offset.
 */
export class WavPlayer {
  private buffer: AudioBuffer | null = null;
  private source: AudioBufferSourceNode | null = null;
  private master: GainNode | null = null;
  private startedAt = 0;
  private offset = 0;
  private playing = false;
  private raf = 0;
  private listeners = new Set<WavPlayerListener>();
  private endedListeners = new Set<() => void>();
  private ended = false;
  private volume = 1;
  private muted = false;

  /** Stable tap point for visualizers (same AudioContext). */
  get outputNode(): GainNode {
    return this.ensureMaster();
  }

  private ensureMaster(): GainNode {
    const ctx = getCtx();
    if (!this.master || this.master.context !== ctx) {
      this.master = ctx.createGain();
      this.master.connect(ctx.destination);
      this.applyGain();
    }
    return this.master;
  }

  private applyGain(): void {
    if (!this.master) return;
    this.master.gain.value = this.muted ? 0 : this.volume;
  }

  setVolume(value: number): void {
    this.volume = Math.max(0, Math.min(1, value));
    if (this.volume > 0 && this.muted) this.muted = false;
    this.ensureMaster();
    this.applyGain();
    this.emit();
  }

  setMuted(muted: boolean): void {
    this.muted = muted;
    this.ensureMaster();
    this.applyGain();
    this.emit();
  }

  toggleMute(): void {
    this.setMuted(!this.muted);
  }

  getVolume(): number {
    return this.volume;
  }

  get isMuted(): boolean {
    return this.muted;
  }

  subscribe(fn: WavPlayerListener): () => void {
    this.listeners.add(fn);
    fn(this.snapshot());
    return () => this.listeners.delete(fn);
  }

  /** Fires only on natural BufferSource completion (not pause/seek/stop). */
  onEnded(fn: () => void): () => void {
    this.endedListeners.add(fn);
    return () => this.endedListeners.delete(fn);
  }

  private emit() {
    const snap = this.snapshot();
    for (const fn of this.listeners) fn(snap);
  }

  private emitEnded() {
    for (const fn of this.endedListeners) fn();
  }

  snapshot() {
    return {
      playing: this.playing,
      currentTime: this.currentTime,
      duration: this.duration,
      volume: this.volume,
      muted: this.muted,
      ended: this.ended,
    };
  }

  get duration(): number {
    return this.buffer?.duration ?? 0;
  }

  get currentTime(): number {
    if (!this.buffer) return 0;
    if (!this.playing) return Math.min(this.offset, this.buffer.duration);
    const ctx = getCtx();
    return Math.min(
      this.offset + (ctx.currentTime - this.startedAt),
      this.buffer.duration,
    );
  }

  get isPlaying(): boolean {
    return this.playing;
  }

  async load(data: ArrayBuffer, fallbackSampleRate = 24000): Promise<number> {
    this.stop(false);
    this.buffer = await decodeAudioData(data, fallbackSampleRate);
    this.offset = 0;
    this.ended = false;
    this.emit();
    return this.buffer.duration;
  }

  async play(): Promise<void> {
    if (!this.buffer) return;
    const ctx = getCtx();
    if (ctx.state === "suspended") await ctx.resume();

    if (this.playing) return;

    // Restart from the beginning if we're at / past the end (or only a
    // negligible tail remains — otherwise play() would blip and stop).
    const remaining = this.buffer.duration - this.offset;
    if (this.ended || remaining <= 0.05) {
      this.offset = 0;
      this.ended = false;
    }

    const master = this.ensureMaster();
    const source = ctx.createBufferSource();
    source.buffer = this.buffer;
    source.connect(master);
    const startOffset = Math.max(
      0,
      Math.min(this.offset, Math.max(0, this.buffer.duration - 0.001)),
    );
    // Assign onended BEFORE start so a zero-length tail still marks EOF.
    source.onended = () => {
      // Ignore stale sources (pause/seek/stop replace the node).
      if (this.source !== source) return;
      this.playing = false;
      this.source = null;
      this.stopTick();
      // Natural end of this BufferSource always means we reached EOF —
      // don't read currentTime here (playing is already false, so it
      // would return the old start offset and leave us stuck near the end).
      this.offset = this.buffer?.duration ?? 0;
      this.ended = true;
      this.emit();
      this.emitEnded();
    };
    source.start(0, startOffset);

    this.source = source;
    this.startedAt = ctx.currentTime;
    this.offset = startOffset;
    this.playing = true;
    this.startTick();
    this.emit();
  }

  pause(): void {
    if (!this.playing) return;
    // Capture while still playing so offset reflects real position.
    const t = this.currentTime;
    this.killSource();
    this.offset = t;
    this.ended = Boolean(this.buffer && t >= this.buffer.duration - 0.05);
    this.playing = false;
    this.stopTick();
    this.emit();
  }

  stop(reset = true): void {
    this.killSource();
    this.playing = false;
    this.stopTick();
    if (reset) {
      this.offset = 0;
      this.ended = false;
    }
    this.emit();
  }

  seek(timeSec: number): void {
    if (!this.buffer) return;
    const next = Math.max(0, Math.min(timeSec, this.buffer.duration));
    const wasPlaying = this.playing;
    this.killSource();
    this.offset = next;
    this.ended = next >= this.buffer.duration - 0.05;
    this.playing = false;
    this.stopTick();
    this.emit();
    if (wasPlaying && !this.ended) {
      void this.play();
    }
  }

  dispose(): void {
    this.stop(true);
    if (this.master) {
      try {
        this.master.disconnect();
      } catch {
        /* ignore */
      }
      this.master = null;
    }
    this.buffer = null;
    this.listeners.clear();
  }

  private killSource(): void {
    if (!this.source) return;
    try {
      this.source.onended = null;
      this.source.stop();
    } catch {
      /* already stopped */
    }
    this.source.disconnect();
    this.source = null;
  }

  private startTick(): void {
    this.stopTick();
    const tick = () => {
      if (!this.playing) return;
      this.emit();
      this.raf = requestAnimationFrame(tick);
    };
    this.raf = requestAnimationFrame(tick);
  }

  private stopTick(): void {
    if (this.raf) {
      cancelAnimationFrame(this.raf);
      this.raf = 0;
    }
  }
}

/** @deprecated Prefer WavPlayer for new UI. Kept for one-shot play. */
export async function playWav(
  data: ArrayBuffer,
  fallbackSampleRate = 24000,
): Promise<{ stop: () => void; durationSec: number }> {
  const player = new WavPlayer();
  const durationSec = await player.load(data, fallbackSampleRate);
  await player.play();
  return {
    durationSec,
    stop: () => player.dispose(),
  };
}

export function downloadBlob(
  data: ArrayBuffer,
  filename: string,
  mime = "application/octet-stream",
) {
  const blob = new Blob([data], { type: mime });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  a.rel = "noopener";
  a.style.display = "none";
  // WebView2 / Tauri often ignore clicks on detached anchors, and revoking
  // the object URL synchronously can cancel the download before it starts.
  document.body.appendChild(a);
  a.click();
  window.setTimeout(() => {
    URL.revokeObjectURL(url);
    a.remove();
  }, 1500);
}

/** Encode mono Float32 PCM (-1..1) to a 16-bit WAV Blob. */
export function encodeWavPcm16(
  samples: Float32Array,
  sampleRate: number,
): Blob {
  const n = samples.length;
  const buffer = new ArrayBuffer(44 + n * 2);
  const view = new DataView(buffer);
  const writeStr = (offset: number, s: string) => {
    for (let i = 0; i < s.length; i++) view.setUint8(offset + i, s.charCodeAt(i));
  };
  writeStr(0, "RIFF");
  view.setUint32(4, 36 + n * 2, true);
  writeStr(8, "WAVE");
  writeStr(12, "fmt ");
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, 1, true);
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * 2, true);
  view.setUint16(32, 2, true);
  view.setUint16(34, 16, true);
  writeStr(36, "data");
  view.setUint32(40, n * 2, true);
  let o = 44;
  for (let i = 0; i < n; i++) {
    const s = Math.max(-1, Math.min(1, samples[i]!));
    view.setInt16(o, s < 0 ? s * 0x8000 : s * 0x7fff, true);
    o += 2;
  }
  return new Blob([buffer], { type: "audio/wav" });
}

/**
 * Decode an arbitrary browser-supported audio blob (e.g. webm from
 * MediaRecorder) into a mono WAV suitable for the upload API.
 */
export async function blobToMonoWav(
  blob: Blob,
  targetRate = 24000,
): Promise<Blob> {
  const ctx = new AudioContext();
  try {
    const raw = await blob.arrayBuffer();
    const decoded = await ctx.decodeAudioData(raw.slice(0));
    const ch0 = decoded.getChannelData(0);
    let mono: Float32Array;
    if (decoded.numberOfChannels === 1) {
      mono = ch0;
    } else {
      mono = new Float32Array(decoded.length);
      for (let c = 0; c < decoded.numberOfChannels; c++) {
        const data = decoded.getChannelData(c);
        for (let i = 0; i < data.length; i++) mono[i]! += data[i]! / decoded.numberOfChannels;
      }
    }
    if (decoded.sampleRate === targetRate) {
      return encodeWavPcm16(mono, targetRate);
    }
    const ratio = decoded.sampleRate / targetRate;
    const outLen = Math.max(1, Math.floor(mono.length / ratio));
    const resampled = new Float32Array(outLen);
    for (let i = 0; i < outLen; i++) {
      const src = i * ratio;
      const i0 = Math.floor(src);
      const i1 = Math.min(i0 + 1, mono.length - 1);
      const t = src - i0;
      resampled[i] = mono[i0]! * (1 - t) + mono[i1]! * t;
    }
    return encodeWavPcm16(resampled, targetRate);
  } finally {
    await ctx.close().catch(() => undefined);
  }
}

export function wordCount(text: string): number {
  const t = text.trim();
  if (!t) return 0;
  return t.split(/\s+/).length;
}

export function estimateDurationSec(text: string, wpm = 150): number {
  return (wordCount(text) / wpm) * 60;
}

export function formatClock(sec: number): string {
  if (!Number.isFinite(sec) || sec < 0) sec = 0;
  const m = Math.floor(sec / 60);
  const s = Math.floor(sec % 60);
  return `${m}:${s.toString().padStart(2, "0")}`;
}
