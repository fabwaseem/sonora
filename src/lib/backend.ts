/** HTTP client for the local FastAPI backend (not Tauri commands). */

import { apiFetch } from "@/lib/apiAccess";

export interface Voice {
  id: string;
  name: string;
  gender: string | null;
  language: string | null;
  source: string;
  engine: string | null;
  reference_transcript: string | null;
  size_bytes?: number | null;
  duration_sec?: number | null;
  sample_rate?: number | null;
  has_avatar?: boolean;
}

/**
 * True when the voice has an on-disk sample (playable / downloadable).
 * Engine speaker catalogs (Kokoro, Qwen) share source="builtin"; once a
 * listen clip exists under voice_samples/, size_bytes is set and Preview works.
 */
export function voiceHasSampleAudio(voice: Voice): boolean {
  return voice.size_bytes != null && voice.size_bytes > 0;
}

/** Built-in catalog speakers owned by a non-cloning engine (Kokoro / Qwen). */
export function isEngineCatalogVoice(voice: Voice): boolean {
  return voice.engine === "kokoro" || voice.engine === "qwen";
}

/** Filesystem clone refs (library + uploads). Excludes engine catalog speakers. */
export function isFileBackedVoice(voice: Voice): boolean {
  if (isEngineCatalogVoice(voice)) return false;
  if (voice.source === "upload") return true;
  return voice.source === "builtin" && voiceHasSampleAudio(voice);
}

/** Any voice the Voices screen can Preview / Download. */
export function isPlayableVoice(voice: Voice): boolean {
  return voiceHasSampleAudio(voice);
}

export function isUserVoice(voice: Voice): boolean {
  return voice.source === "upload";
}

export interface EngineLanguage {
  code: string;
  label?: string;
  name?: string;
}

export interface AsrSegment {
  start: number;
  end: number;
  text: string;
  speaker?: string | null;
}

export interface AsrDiarizationInfo {
  available: boolean;
  downloaded: boolean;
  modelId: string;
  downloadKey: string;
}

export interface AsrEngineInfo {
  name: string;
  display_name: string;
  description: string;
  license: string;
  model_url: string;
  model_id: string;
  loaded: boolean;
  downloaded: boolean;
  active: boolean;
  size: string;
  tier: string;
  specialized_language?: string | null;
  languages: EngineLanguage[];
  partial?: boolean;
}

export interface AsrStatus {
  name: string;
  model_id: string;
  display_name: string;
  description: string;
  license: string;
  model_url: string;
  loaded: boolean;
  downloaded: boolean;
  partial?: boolean;
  languages: EngineLanguage[];
  maxUploadMb: number;
  maxDurationSec: number;
  supportedFormats: string[];
  videoFormats: string[];
  active: string;
  size: string;
  tier: string;
  engines: AsrEngineInfo[];
  diarization?: AsrDiarizationInfo | null;
}

export interface AsrTranscribeResult {
  text: string;
  language: string;
  durationSec: number;
  inferenceMs: number;
  cacheHash: string;
  cacheHit: boolean;
  segments: AsrSegment[];
  diarized: boolean;
}

export interface EngineInfo {
  name: string;
  display_name: string;
  description: string;
  license?: string;
  model_url?: string;
  loaded: boolean;
  installed: boolean;
  downloaded: boolean;
  partial?: boolean;
  active: boolean;
  sample_rate: number | null;
  max_speakers?: number;
  default_cfg_scale: number | null;
  supports_voice_cloning: boolean;
  supports_voice_modes?: boolean;
  supports_style_clone?: boolean;
  supports_style_prompt?: boolean;
  languages: EngineLanguage[];
}

/** Voices the active engine can actually synthesize with. */
export function voiceUsableByEngine(
  voice: Voice,
  engineName: string | null,
  supportsVoiceCloning: boolean,
): boolean {
  if (!engineName) return true;
  if (!supportsVoiceCloning) {
    // Built-in speaker catalogs (Kokoro, Qwen, …)
    return voice.engine === engineName;
  }
  // Cloning engines consume filesystem / clone-ref voices (tagged vibevoice
  // or chatterbox in the registry).
  if (voice.source === "upload" || voice.source === "builtin") {
    return (
      !voice.engine ||
      voice.engine === "vibevoice" ||
      voice.engine === "chatterbox"
    );
  }
  return voice.engine === "vibevoice" || voice.engine === "chatterbox";
}

/** Engines that can synthesize with this voice. */
export function enginesForVoice(
  voice: Voice,
  engines: EngineInfo[],
): EngineInfo[] {
  return engines.filter((e) =>
    voiceUsableByEngine(voice, e.name, e.supports_voice_cloning),
  );
}

export type EnginePrimaryAction = "switch" | "download" | "active";

/** Isolated-venv engines that support Install / Uninstall APIs. */
export const INSTALLABLE = new Set([
  "chatterbox",
  "omnivoice",
  "voxcpm",
  "qwen",
  "xtts",
]);

/** Engines whose weights are fetched via POST /api/engines/{name}/download. */
export const DOWNLOADABLE = new Set([
  "vibevoice",
  "kokoro",
  "chatterbox",
  "omnivoice",
  "voxcpm",
  "qwen",
  "xtts",
  "speaker-embed",
]);

/** Speech-to-text Whisper sizes (not shown in the TTS model manager). */
export const ASR_DOWNLOADABLE = new Set([
  "whisper",
  "whisper-tiny",
  "whisper-small",
  "whisper-turbo",
  "whisper-distil",
  "whisper-large-v3",
  "whisper-urdu-turbo",
  "whisper-urdu",
  "parakeet-tdt",
  "nemotron-streaming",
]);

export type AsrPrimaryAction = "active" | "download" | "switch";

export function asrNeedsWeightDownload(engine: AsrEngineInfo): boolean {
  return ASR_DOWNLOADABLE.has(engine.name) && (!engine.downloaded || Boolean(engine.partial));
}

export function asrPrimaryAction(engine: AsrEngineInfo): AsrPrimaryAction {
  if (engine.active && engine.downloaded && !engine.partial) return "active";
  if (asrNeedsWeightDownload(engine)) return "download";
  if (engine.active) return "active";
  return "switch";
}

/**
 * Engines that need a weight download via POST /api/engines/{name}/download
 * before Switch/load is useful.
 */
export function engineNeedsWeightDownload(engine: EngineInfo): boolean {
  return DOWNLOADABLE.has(engine.name) && (!engine.downloaded || Boolean(engine.partial));
}

export function engineReadyToSwitch(engine: EngineInfo): boolean {
  return engine.installed && !engineNeedsWeightDownload(engine);
}

/** True when the engine still needs setup (env and/or weights). */
export function engineNeedsDownload(engine: EngineInfo): boolean {
  if (INSTALLABLE.has(engine.name) && !engine.installed) return true;
  return engineNeedsWeightDownload(engine);
}

/**
 * Underlying job for the unified "Download" button.
 * Install (env) auto-chains to weight download when needed.
 */
export function engineDownloadJobKind(
  engine: EngineInfo,
): "install" | "download" | null {
  if (INSTALLABLE.has(engine.name) && !engine.installed) return "install";
  if (engineNeedsWeightDownload(engine)) return "download";
  return null;
}

export function enginePrimaryAction(engine: EngineInfo): EnginePrimaryAction {
  if (engineNeedsDownload(engine)) return "download";
  if (engine.active) return "active";
  return "switch";
}

/** Simple ready / not-ready label for the model list. */
export function engineStatusLabel(
  engine: EngineInfo,
  isActive: boolean,
): string {
  if (engine.partial) return "Incomplete";
  if (isActive && engine.loaded) return "Loaded";
  if (engineReadyToSwitch(engine)) return "Ready";
  return "Not downloaded";
}

/** How weight status should read in the model manager. */
export type WeightsStatusMode = "required" | "lazy" | "ready";

export function engineWeightsStatusMode(engine: EngineInfo): WeightsStatusMode {
  if (engine.downloaded && !engine.partial) return "ready";
  if (engine.partial || DOWNLOADABLE.has(engine.name)) return "required";
  return "lazy";
}

export const DELETABLE = new Set([
  "vibevoice",
  "kokoro",
  "omnivoice",
  "voxcpm",
  "qwen",
  "chatterbox",
  "xtts",
  "whisper",
  "whisper-tiny",
  "whisper-small",
  "whisper-turbo",
  "whisper-distil",
  "whisper-large-v3",
  "whisper-urdu-turbo",
  "whisper-urdu",
  "parakeet-tdt",
  "nemotron-streaming",
  "speaker-embed",
]);

export const MODEL_SIZE_LABEL: Record<string, string> = {
  vibevoice: "~5.4 GB",
  kokoro: "~350 MB",
  omnivoice: "~3.3 GB",
  voxcpm: "~5 GB",
  qwen: "~4.5 GB",
  chatterbox: "~3.2 GB",
  xtts: "~5.7 GB",
  whisper: "~1.6 GB",
  "whisper-tiny": "~150 MB",
  "whisper-small": "~1.0 GB",
  "whisper-turbo": "~1.6 GB",
  "whisper-distil": "~1.5 GB",
  "whisper-large-v3": "~3.0 GB",
  "whisper-urdu-turbo": "~1.6 GB",
  "whisper-urdu": "~3.0 GB",
  "parakeet-tdt": "~650 MB",
  "nemotron-streaming": "~600 MB",
  "speaker-embed": "~360 MB",
};

export const ASR_TIER_LABEL: Record<string, string> = {
  fastest: "Fastest",
  fast: "Fast",
  speed: "Speed",
  streaming: "Streaming",
  balanced: "Recommended",
  quality: "Best quality",
};

export interface HealthResponse {
  status: string;
  version?: string;
  device?: string;
  active_engine?: string | null;
  sampling_rate?: number;
}

export interface SynthResult {
  audioData: ArrayBuffer;
  sampleRate: number;
  durationSec: number;
  inferenceMs: number;
  cacheHit: boolean;
  cacheHash: string | null;
}

export interface CacheEntryInfo {
  hash: string;
  sample_rate: number;
  duration_sec: number;
  inference_ms: number;
  size_bytes: number;
  created_at: number;
  text: string | null;
  voice: string | null;
  name: string;
}

export interface CacheListResponse {
  enabled: boolean;
  directory: string;
  entry_count: number;
  max_entries: number;
  entries: CacheEntryInfo[];
}

export interface InstallStatus {
  state: "not_installed" | "installing" | "installed" | "error";
  log: string[];
  returncode: number | null;
}

export interface DownloadStatus {
  engine: string | null;
  state: "idle" | "downloading" | "done" | "error" | "cancelled";
  percent: number | null;
  downloaded_bytes: number;
  total_bytes: number | null;
  speed_bps: number | null;
  eta_sec: number | null;
  current_file: string | null;
  log: string[];
  error: string | null;
  returncode: number | null;
}

export interface DeleteWeightsStatus {
  engine: string | null;
  state: "idle" | "deleting" | "deleted" | "error";
  log: string[];
  error: string | null;
}

export interface UninstallStatus {
  state: "idle" | "uninstalling" | "uninstalled" | "error";
  log: string[];
  error: string | null;
}

export class BackendError extends Error {
  constructor(
    message: string,
    readonly status: number,
  ) {
    super(message);
    this.name = "BackendError";
  }
}

async function jsonOrThrow<T>(res: Response): Promise<T> {
  if (!res.ok) {
    let detail = res.statusText;
    try {
      const body = (await res.json()) as {
        detail?: string | Array<{ msg?: string }>;
      };
      if (typeof body.detail === "string") detail = body.detail;
      else if (Array.isArray(body.detail)) {
        detail =
          body.detail.map((d) => d.msg).filter(Boolean).join("; ") || detail;
      }
    } catch {
      /* keep statusText */
    }
    throw new BackendError(detail, res.status);
  }
  return (await res.json()) as T;
}

function eng(api: string, name: string, suffix = "") {
  return `${api}/engines/${encodeURIComponent(name)}${suffix}`;
}

type AsrStatusPayload = {
  name: string;
  model_id: string;
  display_name?: string;
  description?: string;
  license?: string;
  model_url?: string;
  loaded: boolean;
  downloaded: boolean;
  partial?: boolean;
  languages?: EngineLanguage[];
  max_upload_mb?: number;
  max_duration_sec?: number;
  supported_formats?: string[];
  video_formats?: string[];
  active?: string;
  size?: string;
  tier?: string;
  engines?: {
    name: string;
    display_name?: string;
    description?: string;
    license?: string;
    model_url?: string;
    model_id?: string;
    loaded?: boolean;
    downloaded?: boolean;
    partial?: boolean;
    active?: boolean;
    size?: string;
    tier?: string;
    specialized_language?: string | null;
    languages?: EngineLanguage[];
  }[];
  diarization?: {
    available?: boolean;
    downloaded?: boolean;
    model_id?: string;
    download_key?: string;
  } | null;
};

function mapAsrEngine(e: NonNullable<AsrStatusPayload["engines"]>[number]): AsrEngineInfo {
  return {
    name: e.name,
    display_name: e.display_name ?? e.name,
    description: e.description ?? "",
    license: e.license ?? "",
    model_url: e.model_url ?? "",
    model_id: e.model_id ?? "",
    loaded: Boolean(e.loaded),
    downloaded: Boolean(e.downloaded),
    partial: Boolean(e.partial),
    active: Boolean(e.active),
    size: e.size ?? "",
    tier: e.tier ?? "",
    specialized_language: e.specialized_language ?? null,
    languages: e.languages ?? [],
  };
}

function mapAsrStatus(data: AsrStatusPayload): AsrStatus {
  const engines = (data.engines ?? []).map(mapAsrEngine);
  const d = data.diarization;
  return {
    name: data.name,
    model_id: data.model_id,
    display_name: data.display_name ?? "Whisper",
    description: data.description ?? "",
    license: data.license ?? "",
    model_url: data.model_url ?? "",
    loaded: data.loaded,
    downloaded: data.downloaded,
    partial: Boolean(data.partial),
    languages: data.languages ?? [],
    maxUploadMb: data.max_upload_mb ?? 10240,
    maxDurationSec: data.max_duration_sec ?? 3600,
    supportedFormats: data.supported_formats ?? [],
    videoFormats: data.video_formats ?? [],
    active: data.active ?? data.name,
    size: data.size ?? "",
    tier: data.tier ?? "",
    engines,
    diarization: d
      ? {
          available: Boolean(d.available),
          downloaded: Boolean(d.downloaded),
          modelId: d.model_id ?? "",
          downloadKey: d.download_key ?? "speaker-embed",
        }
      : null,
  };
}

export function createBackend(baseUrl: string) {
  const isTauri =
    typeof window !== "undefined" &&
    ("__TAURI_INTERNALS__" in window || "__TAURI__" in window);
  const isViteDev =
    typeof window !== "undefined" && window.location.port === "1420";
  // Dev Vite uses the /api proxy; packaged Tauri (and any non-dev host)
  // talks to the local FastAPI absolute URL.
  const root = baseUrl.replace(/\/$/, "");
  const api = isViteDev && !isTauri ? "/api" : `${root}/api`;

  return {
    baseUrl: root,
    /** HTTP prefix for REST calls (`/api` in Vite dev, absolute otherwise). */
    api,

    health: async () =>
      jsonOrThrow<HealthResponse>(await apiFetch(`${api}/health`)),

    listVoices: async (): Promise<Voice[]> => {
      const data = await jsonOrThrow<{ voices: Voice[] }>(
        await apiFetch(`${api}/voices`),
      );
      return data.voices ?? [];
    },

    uploadVoice: async (
      file: Blob,
      meta: {
        name?: string;
        gender?: string;
        language?: string;
        filename?: string;
        avatar?: Blob | null;
        avatarFilename?: string;
      } = {},
    ): Promise<{
      id: string;
      name: string;
      size_bytes: number;
      duration_sec: number;
      sample_rate: number;
    }> => {
      const form = new FormData();
      form.append(
        "file",
        file,
        meta.filename ?? (file instanceof File ? file.name : "recording.wav"),
      );
      if (meta.name?.trim()) form.append("name", meta.name.trim());
      if (meta.gender) form.append("gender", meta.gender);
      if (meta.language?.trim()) form.append("language", meta.language.trim());
      if (meta.avatar) {
        form.append(
          "avatar",
          meta.avatar,
          meta.avatarFilename ??
            (meta.avatar instanceof File ? meta.avatar.name : "avatar.jpg"),
        );
      }
      return jsonOrThrow(
        await apiFetch(`${api}/voices/upload`, { method: "POST", body: form }),
      );
    },

    uploadVoiceAvatar: async (
      voiceId: string,
      file: Blob,
      filename = "avatar.jpg",
    ): Promise<Voice> => {
      const form = new FormData();
      form.append(
        "file",
        file,
        file instanceof File ? file.name : filename,
      );
      return jsonOrThrow<Voice>(
        await apiFetch(`${api}/voices/${encodeURIComponent(voiceId)}/avatar`, {
          method: "POST",
          body: form,
        }),
      );
    },

    clearVoiceAvatar: async (voiceId: string): Promise<Voice> =>
      jsonOrThrow<Voice>(
        await apiFetch(`${api}/voices/${encodeURIComponent(voiceId)}/avatar`, {
          method: "DELETE",
        }),
      ),

    deleteVoice: async (voiceId: string): Promise<void> => {
      const res = await apiFetch(
        `${api}/voices/${encodeURIComponent(voiceId)}`,
        { method: "DELETE" },
      );
      if (!res.ok) {
        let detail = res.statusText;
        try {
          const body = (await res.json()) as { detail?: string };
          if (body.detail) detail = body.detail;
        } catch {
          /* keep */
        }
        throw new BackendError(detail, res.status);
      }
    },

    updateVoiceMeta: async (
      voiceId: string,
      meta: {
        name?: string | null;
        gender?: string | null;
        language?: string | null;
        reference_transcript?: string | null;
      },
    ): Promise<Voice> =>
      jsonOrThrow<Voice>(
        await apiFetch(`${api}/voices/${encodeURIComponent(voiceId)}/meta`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(meta),
        }),
      ),

    fetchVoiceAudio: async (
      voiceId: string,
    ): Promise<{ data: ArrayBuffer; filename: string }> => {
      const res = await apiFetch(
        `${api}/voices/${encodeURIComponent(voiceId)}/audio`,
      );
      if (!res.ok) {
        throw new BackendError(
          res.statusText || "Failed to load voice audio",
          res.status,
        );
      }
      const cd = res.headers.get("Content-Disposition") ?? "";
      const match = /filename="?([^";]+)"?/i.exec(cd);
      const filename = match?.[1] ?? `${voiceId}.wav`;
      return { data: await res.arrayBuffer(), filename };
    },

    exportVoicesZip: async (): Promise<ArrayBuffer> => {
      const res = await apiFetch(`${api}/voices/export`);
      if (!res.ok) {
        let detail = res.statusText;
        try {
          const body = (await res.json()) as { detail?: string };
          if (body.detail) detail = body.detail;
        } catch {
          /* keep */
        }
        throw new BackendError(detail, res.status);
      }
      return res.arrayBuffer();
    },

    listEngines: async (): Promise<{
      engines: EngineInfo[];
      active: string | null;
    }> => {
      const data = await jsonOrThrow<{
        engines: EngineInfo[];
        active: string | null;
      }>(await apiFetch(`${api}/engines`));
      return {
        engines: data.engines ?? [],
        active: data.active ?? null,
      };
    },

    activateEngine: async (name: string) =>
      jsonOrThrow<EngineInfo>(
        await apiFetch(`${api}/engines/activate`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ name }),
        }),
      ),

    loadEngine: async (name: string) =>
      jsonOrThrow<EngineInfo>(
        await apiFetch(eng(api, name, "/load"), { method: "POST" }),
      ),

    startInstall: async (name: string) =>
      jsonOrThrow<InstallStatus>(
        await apiFetch(eng(api, name, "/install"), { method: "POST" }),
      ),

    getInstallStatus: async (name: string) =>
      jsonOrThrow<InstallStatus>(await apiFetch(eng(api, name, "/install"))),

    startDownload: async (name: string, opts?: { forceFresh?: boolean }) =>
      jsonOrThrow<DownloadStatus>(
        await apiFetch(
          eng(
            api,
            name,
            opts?.forceFresh ? "/download?force_fresh=true" : "/download",
          ),
          { method: "POST" },
        ),
      ),

    getDownloadStatus: async (name: string) =>
      jsonOrThrow<DownloadStatus>(await apiFetch(eng(api, name, "/download"))),

    cancelDownload: async (name: string) =>
      jsonOrThrow<DownloadStatus>(
        await apiFetch(eng(api, name, "/download/cancel"), { method: "POST" }),
      ),

    cancelSynthesize: async () =>
      jsonOrThrow<{ state: string; cancelled: boolean }>(
        await apiFetch(`${api}/synthesize/cancel`, { method: "POST" }),
      ),

    asrStatus: async (): Promise<AsrStatus> => {
      const data = await jsonOrThrow<AsrStatusPayload>(
        await apiFetch(`${api}/asr/status`),
      );
      return mapAsrStatus(data);
    },

    listAsrEngines: async (): Promise<{
      active: string;
      engines: AsrEngineInfo[];
    }> => {
      const data = await jsonOrThrow<{
        active: string;
        engines: NonNullable<AsrStatusPayload["engines"]>;
      }>(await apiFetch(`${api}/asr/engines`));
      return {
        active: data.active,
        engines: (data.engines ?? []).map(mapAsrEngine),
      };
    },

    activateAsr: async (name: string): Promise<AsrStatus> => {
      const data = await jsonOrThrow<AsrStatusPayload>(
        await apiFetch(`${api}/asr/activate`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ name }),
        }),
      );
      return mapAsrStatus(data);
    },

    cancelTranscribe: async () =>
      jsonOrThrow<{ state: string; cancelled: boolean }>(
        await apiFetch(`${api}/asr/transcribe/cancel`, { method: "POST" }),
      ),

    transcribe: async (options: {
      file?: Blob;
      filename?: string;
      cacheHash?: string;
      language?: string | null;
      timestamps?: boolean;
      diarize?: boolean;
      minSpeakers?: number | null;
      maxSpeakers?: number | null;
      signal?: AbortSignal;
    }): Promise<AsrTranscribeResult> => {
      const form = new FormData();
      if (options.cacheHash) {
        form.append("cache_hash", options.cacheHash);
      } else if (options.file) {
        form.append(
          "file",
          options.file,
          options.filename ??
            (options.file instanceof File ? options.file.name : "audio.wav"),
        );
      } else {
        throw new BackendError("provide a file or cache hash", 400);
      }
      if (options.language) form.append("language", options.language);
      form.append("timestamps", options.timestamps ? "true" : "false");
      form.append("diarize", options.diarize ? "true" : "false");
      if (options.minSpeakers != null) {
        form.append("min_speakers", String(options.minSpeakers));
      }
      if (options.maxSpeakers != null) {
        form.append("max_speakers", String(options.maxSpeakers));
      }

      const res = await apiFetch(`${api}/asr/transcribe`, {
        method: "POST",
        body: form,
        signal: options.signal,
      });
      if (!res.ok) {
        let detail = res.statusText;
        try {
          const body = (await res.json()) as { detail?: string };
          if (body.detail) detail = body.detail;
        } catch {
          /* keep */
        }
        throw new BackendError(detail, res.status);
      }
      const data = (await res.json()) as {
        text: string;
        language: string;
        duration_sec: number;
        inference_ms: number;
        cache_hash: string;
        cache_hit?: boolean;
        diarized?: boolean;
        segments?: {
          start: number;
          end: number;
          text: string;
          speaker?: string | null;
        }[];
      };
      return {
        text: data.text,
        language: data.language,
        durationSec: data.duration_sec,
        inferenceMs: data.inference_ms,
        cacheHash: data.cache_hash,
        cacheHit: Boolean(data.cache_hit),
        diarized: Boolean(data.diarized),
        segments: (data.segments ?? []).map((s) => ({
          start: s.start,
          end: s.end,
          text: s.text,
          speaker: s.speaker ?? null,
        })),
      };
    },

    startDeleteWeights: async (name: string) =>
      jsonOrThrow<DeleteWeightsStatus>(
        await apiFetch(eng(api, name, "/delete-weights"), { method: "POST" }),
      ),

    getDeleteWeightsStatus: async (name: string) =>
      jsonOrThrow<DeleteWeightsStatus>(
        await apiFetch(eng(api, name, "/delete-weights")),
      ),

    startUninstall: async (name: string) =>
      jsonOrThrow<UninstallStatus>(
        await apiFetch(eng(api, name, "/uninstall"), { method: "POST" }),
      ),

    getUninstallStatus: async (name: string) =>
      jsonOrThrow<UninstallStatus>(await apiFetch(eng(api, name, "/uninstall"))),

    synthesize: async (
      text: string,
      speakers: { name: string; voice: string }[],
      options?: {
        cfgScale?: number;
        cfgWeight?: number;
        exaggeration?: number;
        languageId?: string;
        inferenceSteps?: number;
        speed?: number;
        temperature?: number;
        topP?: number;
        topK?: number;
        repetitionPenalty?: number;
        seed?: number | null;
        signal?: AbortSignal;
      },
    ): Promise<SynthResult> => {
      const o = options ?? {};
      const res = await apiFetch(`${api}/synthesize`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        signal: o.signal,
        body: JSON.stringify({
          text,
          speakers,
          ...(o.cfgScale !== undefined ? { cfg_scale: o.cfgScale } : {}),
          ...(o.cfgWeight !== undefined ? { cfg_weight: o.cfgWeight } : {}),
          ...(o.exaggeration !== undefined
            ? { exaggeration: o.exaggeration }
            : {}),
          ...(o.languageId ? { language_id: o.languageId } : {}),
          ...(o.inferenceSteps !== undefined
            ? { inference_steps: o.inferenceSteps }
            : {}),
          ...(o.speed !== undefined ? { speed: o.speed } : {}),
          ...(o.temperature !== undefined ? { temperature: o.temperature } : {}),
          ...(o.topP !== undefined ? { top_p: o.topP } : {}),
          ...(o.topK !== undefined ? { top_k: o.topK } : {}),
          ...(o.repetitionPenalty !== undefined
            ? { repetition_penalty: o.repetitionPenalty }
            : {}),
          ...(o.seed != null ? { seed: o.seed } : {}),
        }),
      });
      if (!res.ok) {
        let detail = res.statusText;
        try {
          const body = (await res.json()) as { detail?: string };
          if (body.detail) detail = body.detail;
        } catch {
          /* keep */
        }
        throw new BackendError(detail, res.status);
      }

      const audioData = await res.arrayBuffer();
      const rawRate = Number(res.headers.get("X-Sample-Rate") ?? "24000");
      const sampleRate =
        Number.isFinite(rawRate) && rawRate >= 3000 ? rawRate : 24000;
      return {
        audioData,
        sampleRate,
        durationSec: Number(res.headers.get("X-Audio-Duration-Sec") ?? "0"),
        inferenceMs: Number(res.headers.get("X-Inference-Ms") ?? "0"),
        cacheHit: res.headers.get("X-Cache") === "hit",
        cacheHash: res.headers.get("X-Cache-Hash"),
      };
    },

    listCache: async () =>
      jsonOrThrow<CacheListResponse>(await apiFetch(`${api}/cache`)),

    fetchCacheAudio: async (hash: string): Promise<ArrayBuffer> => {
      const res = await apiFetch(
        `${api}/cache/${encodeURIComponent(hash)}/audio`,
      );
      if (!res.ok) {
        throw new BackendError(res.statusText || "Failed to load audio", res.status);
      }
      return res.arrayBuffer();
    },

    deleteCacheEntry: async (hash: string) =>
      jsonOrThrow<{ deleted: string }>(
        await apiFetch(`${api}/cache/${encodeURIComponent(hash)}`, {
          method: "DELETE",
        }),
      ),
  };
}

export type BackendClient = ReturnType<typeof createBackend>;

export function formatBytes(b: number): string {
  if (b >= 1e9) return `${(b / 1e9).toFixed(2)} GB`;
  if (b >= 1e6) return `${(b / 1e6).toFixed(0)} MB`;
  if (b >= 1e3) return `${(b / 1e3).toFixed(0)} KB`;
  return `${b} B`;
}

export function formatSpeed(bps: number | null): string {
  return bps && bps > 0 ? `${(bps / 1e6).toFixed(1)} MB/s` : "—";
}

export function formatEta(s: number | null): string {
  if (s == null || !Number.isFinite(s)) return "—";
  const m = Math.floor(s / 60);
  const sec = Math.floor(s % 60);
  return `${m}:${String(sec).padStart(2, "0")}`;
}
