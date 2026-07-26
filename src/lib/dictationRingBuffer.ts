/**
 * Dynamic PCM ring buffer for streaming dictation.
 * Holds a rolling window (default 5s) so mid-ticks stay bounded while
 * still giving Whisper enough context.
 */

export class PcmRingBuffer {
  private chunks: Float32Array[] = [];
  private totalSamples = 0;
  private readonly maxSamples: number;

  constructor(
    sampleRate: number,
    maxSeconds = 5,
  ) {
    this.maxSamples = Math.max(1, Math.floor(sampleRate * maxSeconds));
  }

  get samples(): number {
    return this.totalSamples;
  }

  get empty(): boolean {
    return this.totalSamples === 0;
  }

  clear(): void {
    this.chunks = [];
    this.totalSamples = 0;
  }

  push(frame: Float32Array): void {
    if (!frame.length) return;
    this.chunks.push(frame);
    this.totalSamples += frame.length;
    this.trim();
  }

  /** Concatenate current buffer into one Float32Array. */
  concat(): Float32Array {
    if (!this.chunks.length) return new Float32Array(0);
    if (this.chunks.length === 1) return this.chunks[0]!;
    const out = new Float32Array(this.totalSamples);
    let o = 0;
    for (const c of this.chunks) {
      out.set(c, o);
      o += c.length;
    }
    return out;
  }

  private trim(): void {
    while (this.totalSamples > this.maxSamples && this.chunks.length > 1) {
      const drop = this.chunks.shift()!;
      this.totalSamples -= drop.length;
    }
    // If a single chunk still exceeds the cap, keep its tail.
    if (this.totalSamples > this.maxSamples && this.chunks.length === 1) {
      const only = this.chunks[0]!;
      const keep = only.subarray(only.length - this.maxSamples);
      this.chunks = [new Float32Array(keep)];
      this.totalSamples = keep.length;
    }
  }
}

/**
 * Dual-threshold energy VAD with Silero-inspired timings.
 * speechStartMs: energy must stay high this long before speech is "on"
 * speechEndMs: silence hangover before speech is "off"
 * padMs: retained for trim preroll (caller uses)
 */
export class EnergyVad {
  private inSpeech = false;
  private speechHoldSamples = 0;
  private silenceSamples = 0;
  private readonly speechStartNeed: number;
  private readonly speechEndNeed: number;
  private readonly speechOn: number;
  private readonly speechOff: number;

  constructor(
    sampleRate: number,
    opts: {
      speechStartMs?: number;
      speechEndMs?: number;
      speechOn?: number;
      speechOff?: number;
    } = {},
  ) {
    this.speechStartNeed = Math.floor(
      sampleRate * ((opts.speechStartMs ?? 120) / 1000),
    );
    this.speechEndNeed = Math.floor(
      sampleRate * ((opts.speechEndMs ?? 250) / 1000),
    );
    this.speechOn = opts.speechOn ?? 0.024;
    this.speechOff = opts.speechOff ?? 0.014;
  }

  get speaking(): boolean {
    return this.inSpeech;
  }

  /** Feed one audio frame; returns whether silence hangover just sealed. */
  push(frameLen: number, rms: number): { sealed: boolean; speechFrame: boolean } {
    const thresh = this.inSpeech ? this.speechOff : this.speechOn;
    if (rms >= thresh) {
      this.silenceSamples = 0;
      this.speechHoldSamples += frameLen;
      const speechFrame = this.speechHoldSamples >= this.speechStartNeed;
      if (speechFrame) this.inSpeech = true;
      return { sealed: false, speechFrame: speechFrame || this.inSpeech };
    }

    this.speechHoldSamples = 0;
    this.silenceSamples += frameLen;
    if (this.inSpeech && this.silenceSamples >= this.speechEndNeed) {
      this.inSpeech = false;
      this.silenceSamples = 0;
      return { sealed: true, speechFrame: false };
    }
    return { sealed: false, speechFrame: false };
  }

  reset(): void {
    this.inSpeech = false;
    this.speechHoldSamples = 0;
    this.silenceSamples = 0;
  }
}
