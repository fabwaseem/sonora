/**
 * Cheap pre-STT speech gate — adapted from OpenWhispr localSpeechGate.
 * Rejects silence / insufficient speech before an expensive Whisper round-trip.
 */

export type SpeechGateState = {
  peakRms: number;
  peakAmplitude: number;
  windowCount: number;
  speechWindowCount: number;
  consecutiveSpeechWindows: number;
  maxConsecutiveSpeechWindows: number;
};

export type SpeechGateDecision = {
  skip: boolean;
  reason:
    | "unavailable"
    | "silence"
    | "insufficient_speech"
    | "speech_detected";
  peakRms: number;
  peakAmplitude: number;
  windowCount: number;
  speechWindowCount: number;
  maxConsecutiveSpeechWindows: number;
};

const SILENCE_RMS = 0.002;
const SPEECH_WINDOW_RMS = 0.003;
const SPEECH_WINDOW_PEAK = 0.02;
const STRONG_SPEECH_RMS = 0.006;

export function createSpeechGateState(): SpeechGateState {
  return {
    peakRms: 0,
    peakAmplitude: 0,
    windowCount: 0,
    speechWindowCount: 0,
    consecutiveSpeechWindows: 0,
    maxConsecutiveSpeechWindows: 0,
  };
}

export function recordSpeechWindow(
  state: SpeechGateState,
  rms: number,
  peak: number,
): void {
  state.windowCount += 1;
  state.peakRms = Math.max(state.peakRms, rms);
  state.peakAmplitude = Math.max(state.peakAmplitude, peak);

  const isSpeech = rms >= SPEECH_WINDOW_RMS && peak >= SPEECH_WINDOW_PEAK;
  if (!isSpeech) {
    state.consecutiveSpeechWindows = 0;
    return;
  }
  state.speechWindowCount += 1;
  state.consecutiveSpeechWindows += 1;
  state.maxConsecutiveSpeechWindows = Math.max(
    state.maxConsecutiveSpeechWindows,
    state.consecutiveSpeechWindows,
  );
}

export function speechGateDecision(state: SpeechGateState): SpeechGateDecision {
  const metrics = {
    peakRms: state.peakRms,
    peakAmplitude: state.peakAmplitude,
    windowCount: state.windowCount,
    speechWindowCount: state.speechWindowCount,
    maxConsecutiveSpeechWindows: state.maxConsecutiveSpeechWindows,
  };

  if (!state.windowCount) {
    return { skip: false, reason: "unavailable", ...metrics };
  }
  if (state.peakRms < SILENCE_RMS) {
    return { skip: true, reason: "silence", ...metrics };
  }
  const hasSpeech =
    state.speechWindowCount >= 1 || state.peakRms >= STRONG_SPEECH_RMS;
  if (!hasSpeech) {
    return { skip: true, reason: "insufficient_speech", ...metrics };
  }
  return { skip: false, reason: "speech_detected", ...metrics };
}

/** Frame RMS + peak for a PCM window. */
export function frameMetrics(samples: Float32Array): { rms: number; peak: number } {
  let sum = 0;
  let peak = 0;
  for (let i = 0; i < samples.length; i++) {
    const s = samples[i]!;
    const a = Math.abs(s);
    if (a > peak) peak = a;
    sum += s * s;
  }
  return {
    rms: samples.length ? Math.sqrt(sum / samples.length) : 0,
    peak,
  };
}
