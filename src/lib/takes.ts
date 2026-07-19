/** UI model for a generated clip — backed by the backend synth cache. */

export type GenerationTake = {
  /** Cache content hash (stable id). */
  id: string;
  text: string;
  name: string;
  voiceName: string;
  voiceId: string;
  engineName: string;
  durationSec: number;
  sampleRate: number;
  createdAt: number;
  sizeBytes: number;
  cacheHit?: boolean;
};

export type CacheEntryInfo = {
  hash: string;
  sample_rate: number;
  duration_sec: number;
  inference_ms: number;
  size_bytes: number;
  created_at: number;
  text: string | null;
  voice: string | null;
  name: string;
};

export function cacheEntryToTake(
  entry: CacheEntryInfo,
  voiceNameLookup?: (voiceId: string) => string | undefined,
): GenerationTake {
  const voiceId = entry.voice ?? "";
  const createdMs =
    entry.created_at < 1e12 ? entry.created_at * 1000 : entry.created_at;
  return {
    id: entry.hash,
    text: entry.text?.trim() || entry.name,
    name: entry.name,
    voiceName: (voiceId && voiceNameLookup?.(voiceId)) || voiceId || "Voice",
    voiceId,
    engineName: "",
    durationSec: entry.duration_sec,
    sampleRate: entry.sample_rate,
    createdAt: createdMs,
    sizeBytes: entry.size_bytes,
  };
}

export function takeFilename(take: GenerationTake): string {
  const stamp = new Date(take.createdAt)
    .toISOString()
    .slice(0, 19)
    .replace(/[:T]/g, "-");
  const slug = (take.name || "voice")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "")
    .slice(0, 40);
  return `${slug || "voice"}-${stamp}.wav`;
}
