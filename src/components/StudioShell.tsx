import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  ArrowsClockwise,
  CaretRight,
  CircleNotch,
  ClockCounterClockwise,
  GearSix,
  Keyboard,
  MagicWand,
  Microphone,
  Pause,
  Play,
  SidebarSimple,
  Waveform,
} from "@phosphor-icons/react";
import { AnimatePresence, motion, useReducedMotion } from "motion/react";
import { Button } from "@/components/ui/button";
import { Select } from "@/components/ui/select";
import {
  StudioFade,
  StudioStagger,
  StudioStaggerItem,
} from "@/components/ui/studio-fade";
import {
  STUDIO_NAV_WIDTH,
  TTS_RAIL_WIDTH,
  studioRailTransition,
} from "@/lib/studioMotion";
import { BootScreen } from "@/components/BootScreen";
import { ConfirmDialog } from "@/components/ConfirmDialog";
import { GenerateDock } from "@/components/GenerateDock";
import { PlayerScreen } from "@/components/PlayerScreen";
import { RecentTakesPanel } from "@/components/RecentTakesPanel";
// import { SessionTakesBox } from "@/components/SessionTakesBox";
import { SttScreen, type SttPendingTake } from "@/components/SttScreen";
import { DictationScreen } from "@/components/DictationScreen";
import { VoicesManagerScreen } from "@/components/VoicesManagerScreen";
import { VoiceAvatar } from "@/components/VoiceAvatar";
import { ToastHost, type ToastItem } from "@/components/ToastHost";
import { EngineManager } from "@/components/EngineManager";
import { AsrManager } from "@/components/AsrManager";
import { DownloadsManager } from "@/components/DownloadsManager";
import { SettingsScreen } from "@/components/SettingsScreen";
import type { EngineJobKind } from "@/components/EngineJobDialog";
import { useEngineJobs, isAsrJobEngine } from "@/hooks/useEngineJobs";
import { api as desktopApi } from "@/lib/api";
import {
  createBackend,
  ASR_DOWNLOADABLE,
  ASR_TIER_LABEL,
  DOWNLOADABLE,
  INSTALLABLE,
  asrNeedsWeightDownload,
  engineDownloadJobKind,
  engineNeedsDownload,
  enginesForVoice,
  voiceHasSampleAudio,
  voiceUsableByEngine,
  type AsrEngineInfo,
  type BackendClient,
  type EngineInfo,
  type Voice,
} from "@/lib/backend";
import { downloadBlob, WavPlayer, wordCount } from "@/lib/audio";
import {
  getCfgHints,
  getDefaultCfgForEngine,
  isFilterLangEngine,
  isSynthLangEngine,
  estimateGenerationSec,
  QUALITY_TIMESTEPS,
  QWEN_DEFAULTS,
  type VoxQuality,
} from "@/lib/engineHints";
import {
  cycleRepeatMode,
  readAutoplayNext,
  readRepeatMode,
  writeAutoplayNext,
  writeRepeatMode,
  type RepeatMode,
} from "@/lib/playbackPrefs";
import {
  cacheEntryToTake,
  takeFilename,
  type GenerationTake,
} from "@/lib/takes";
import { useSpeechFieldUi } from "@/lib/speechTypography";
import { inferLanguageFromText } from "@/lib/textDirection";
import { cn } from "@/lib/utils";
import { AudioTransportBar } from "@/components/AudioTransportBar";
import { GlobalTransportHost } from "@/components/GlobalTransportHost";

const SAMPLE_SCRIPTS: { id: string; label: string; text: string }[] = [
  {
    id: "welcome",
    label: "Welcome",
    text: "Welcome to Sonora. This is running fully offline on your machine — pick a voice, type a line, and generate.",
  },
  {
    id: "narration",
    label: "English narration",
    text: "The morning fog rolled in from the bay, slow and deliberate, as if the city itself were exhaling. Elena pulled her coat tighter and walked faster, the streetlights still casting pale halos into the grey.",
  },
  {
    id: "howto",
    label: "How-to blurb",
    text: "Welcome! In the next two minutes I'll show you how to set up a fully local text-to-speech pipeline. Everything runs on your own machine, so your scripts and voices never leave your computer.",
  },
  {
    id: "product",
    label: "Product intro",
    text: "Meet the new way to create voiceovers. Write once, hear it instantly, and export studio-quality audio without uploading a single file to the cloud.",
  },
  {
    id: "urdu",
    label: "Urdu narration",
    text: "خوش آمدید! یہ آواز مکمل طور پر آپ کے اپنے کمپیوٹر پر بنائی جا رہی ہے، بغیر انٹرنیٹ کے۔ آپ کوئی بھی تحریر لکھیں اور اسے قدرتی آواز میں سنیں۔",
  },
  {
    id: "hindi",
    label: "Hindi narration",
    text: "स्वागत है! यह आवाज़ पूरी तरह आपके अपने कंप्यूटर पर बनाई जा रही है, बिना इंटरनेट के। आप कोई भी पाठ लिखें और उसे प्राकृतिक आवाज़ में सुनें।",
  },
];

const SAMPLE = SAMPLE_SCRIPTS[0].text;

type StudioMode =
  | "tts"
  | "player"
  | "stt"
  | "voices"
  | "dictation"
  | "settings";
type TtsTab = "tts" | "player" | "voices";

const TTS_TABS: { id: TtsTab; label: string; icon: typeof Waveform }[] = [
  { id: "tts", label: "Generate", icon: Waveform },
  { id: "player", label: "Recents", icon: ClockCounterClockwise },
  { id: "voices", label: "Voices", icon: MagicWand },
];

function isTtsWorkspace(mode: StudioMode): mode is TtsTab {
  return mode === "tts" || mode === "player" || mode === "voices";
}

interface StudioShellProps {
  backendUrl: string;
  navCollapsed: boolean;
  onNavCollapsedChange: (collapsed: boolean) => void;
  /** Keep the title-bar downloads control in sync. */
  onDownloadsChromeChange?: (state: {
    count: number;
    active: boolean;
    open: () => void;
  }) => void;
}

export function StudioShell({
  backendUrl,
  navCollapsed,
  onNavCollapsedChange,
  onDownloadsChromeChange,
}: StudioShellProps) {
  const reduceMotion = useReducedMotion() ?? false;
  const client = useMemo(() => createBackend(backendUrl), [backendUrl]);
  const [voices, setVoices] = useState<Voice[]>([]);
  const [engines, setEngines] = useState<EngineInfo[]>([]);
  const [activeEngine, setActiveEngine] = useState<string | null>(null);
  const [voiceId, setVoiceId] = useState<string | null>(null);
  const [text, setText] = useState(SAMPLE);
  const [cfg, setCfg] = useState(1.3);
  const [exaggeration, setExaggeration] = useState(0.5);
  const [synthLanguage, setSynthLanguage] = useState("");
  const [quality, setQuality] = useState<VoxQuality>(() => {
    try {
      const v = localStorage.getItem("vs.voxcpm.quality");
      if (v === "fast" || v === "balanced" || v === "high") return v;
    } catch {
      /* ignore */
    }
    return "balanced";
  });
  const [kokoroSpeed, setKokoroSpeed] = useState(1);
  const [qwenParams, setQwenParams] = useState({ ...QWEN_DEFAULTS });
  const [busy, setBusy] = useState(false);
  const [genElapsedSec, setGenElapsedSec] = useState(0);
  const [booting, setBooting] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [meta, setMeta] = useState<string | null>(null);
  const [device, setDevice] = useState<string | null>(null);
  const [takes, setTakes] = useState<GenerationTake[]>([]);
  const [sessionTakes, setSessionTakes] = useState<GenerationTake[]>([]);
  const [playerTakeId, setPlayerTakeId] = useState<string | null>(null);
  const [loadedTakeId, setLoadedTakeId] = useState<string | null>(null);
  const [playerUi, setPlayerUi] = useState({
    playing: false,
    currentTime: 0,
    duration: 0,
    volume: 1,
    muted: false,
    ended: false,
  });
  const [repeatMode, setRepeatMode] = useState<RepeatMode>(() =>
    readRepeatMode(),
  );
  const [autoplayNext, setAutoplayNext] = useState(() => readAutoplayNext());
  const [globalBarOpen, setGlobalBarOpen] = useState(false);
  const [toasts, setToasts] = useState<ToastItem[]>([]);
  const [managerOpen, setManagerOpen] = useState(false);
  const [asrManagerOpen, setAsrManagerOpen] = useState(false);
  const [downloadsOpen, setDownloadsOpen] = useState(false);
  const [switchingTo, setSwitchingTo] = useState<string | null>(null);
  const [asrSwitchingTo, setAsrSwitchingTo] = useState<string | null>(null);
  const [asrEngines, setAsrEngines] = useState<AsrEngineInfo[]>([]);
  const [asrActive, setAsrActive] = useState<string | null>(null);
  const [asrEpoch, setAsrEpoch] = useState(0);
  const [sttBusy, setSttBusy] = useState(false);
  const [mode, setMode] = useState<StudioMode>("tts");
  const [langFilter, setLangFilter] = useState<string>("all");
  const [sampleOpen, setSampleOpen] = useState(false);
  const [deleteTarget, setDeleteTarget] = useState<GenerationTake | null>(null);
  const [deleteBusy, setDeleteBusy] = useState(false);
  const [jobSheet, setJobSheet] = useState<{
    kind: EngineJobKind;
    name: string;
    displayName: string;
    autoStart?: boolean;
  } | null>(null);
  const [voicePreviewId, setVoicePreviewId] = useState<string | null>(null);
  const [voicePreviewBusy, setVoicePreviewBusy] = useState<string | null>(null);
  const [sttPendingTake, setSttPendingTake] = useState<SttPendingTake>(null);
  const voicePreviewRef = useRef<WavPlayer | null>(null);
  const playerRef = useRef(new WavPlayer());
  const audioBytesRef = useRef(new Map<string, ArrayBuffer>());
  const naturalEndRef = useRef<() => void>(() => {});
  /** Monotonic id so late synth responses cannot overwrite newer UI state. */
  const genRequestIdRef = useRef(0);
  const urduVoiceTipShownRef = useRef(false);
  const synthAbortRef = useRef<AbortController | null>(null);
  const busyRef = useRef(false);
  const playbackPrefsRef = useRef({
    repeatMode: readRepeatMode() as RepeatMode,
    autoplayNext: readAutoplayNext(),
  });

  useEffect(() => {
    playbackPrefsRef.current = { repeatMode, autoplayNext };
  }, [repeatMode, autoplayNext]);

  const cycleRepeat = useCallback(() => {
    setRepeatMode((prev) => {
      const next = cycleRepeatMode(prev);
      writeRepeatMode(next);
      return next;
    });
  }, []);

  const toggleAutoplay = useCallback(() => {
    setAutoplayNext((prev) => {
      const next = !prev;
      writeAutoplayNext(next);
      return next;
    });
  }, []);

  useEffect(() => {
    const player = playerRef.current;
    const unsub = player.subscribe(setPlayerUi);
    const unsubEnded = player.onEnded(() => naturalEndRef.current());
    return () => {
      unsub();
      unsubEnded();
      player.dispose();
    };
  }, []);

  const voiceNameOf = useCallback(
    (id: string) => voices.find((v) => v.id === id)?.name,
    [voices],
  );

  const refreshTakes = useCallback(async () => {
    try {
      const data = await client.listCache();
      setTakes(data.entries.map((e) => cacheEntryToTake(e, voiceNameOf)));
    } catch {
      /* cache list optional during early boot */
    }
  }, [client, voiceNameOf]);

  const dismissToast = useCallback((id: string) => {
    setToasts((prev) => prev.filter((t) => t.id !== id));
  }, []);

  const pushToast = useCallback(
    (toast: Omit<ToastItem, "id"> & { id?: string }) => {
      const id = toast.id ?? crypto.randomUUID();
      setToasts((prev) => [...prev.slice(-2), { ...toast, id }]);
      return id;
    },
    [],
  );

  const ensureTakeLoaded = useCallback(
    async (take: GenerationTake) => {
      if (loadedTakeId === take.id) return;
      playerRef.current.stop();
      let bytes = audioBytesRef.current.get(take.id);
      if (!bytes) {
        bytes = await client.fetchCacheAudio(take.id);
        audioBytesRef.current.set(take.id, bytes);
      }
      await playerRef.current.load(bytes, take.sampleRate);
      setLoadedTakeId(take.id);
    },
    [client, loadedTakeId],
  );

  const findTake = useCallback(
    (id: string) =>
      sessionTakes.find((t) => t.id === id) ?? takes.find((t) => t.id === id),
    [sessionTakes, takes],
  );

  const applyEngineList = useCallback(
    (list: EngineInfo[], active: string | null) => {
      setEngines(list);
      setActiveEngine((prev) => {
        // Only reset knobs when the active engine actually changes —
        // softRefresh after generate must not wipe speed / CFG / etc.
        if (prev !== active) {
          setCfg(getDefaultCfgForEngine(active));
          setExaggeration(0.5);
          setSynthLanguage("");
          setKokoroSpeed(1);
          setQwenParams({ ...QWEN_DEFAULTS });
        }
        return active;
      });
    },
    [],
  );

  const refresh = useCallback(
    async (api: BackendClient) => {
      setBooting(true);
      setError(null);
      let lastErr: unknown = null;
      for (let i = 0; i < 12; i++) {
        try {
          const health = await api.health();
          setDevice(health.device ?? null);
          lastErr = null;
          break;
        } catch (e) {
          lastErr = e;
          await new Promise((r) => setTimeout(r, 500));
        }
      }
      if (lastErr) {
        setError(lastErr instanceof Error ? lastErr.message : String(lastErr));
        setBooting(false);
        return;
      }

      try {
        const eng = await api.listEngines();
        applyEngineList(eng.engines, eng.active);
      } catch (e) {
        setMeta(e instanceof Error ? e.message : String(e));
      }

      try {
        const voiceList = await api.listVoices();
        setVoices(voiceList);
        const data = await api.listCache();
        const lookup = (id: string) => voiceList.find((v) => v.id === id)?.name;
        setTakes(data.entries.map((e) => cacheEntryToTake(e, lookup)));
      } catch (e) {
        setError(e instanceof Error ? e.message : String(e));
      } finally {
        setBooting(false);
      }
    },
    [applyEngineList],
  );

  const softRefresh = useCallback(async () => {
    try {
      const eng = await client.listEngines();
      applyEngineList(eng.engines, eng.active);
      const voiceList = await client.listVoices();
      setVoices(voiceList);
      const health = await client.health();
      setDevice(health.device ?? null);
      await refreshTakes();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  }, [applyEngineList, client, refreshTakes]);

  useEffect(() => {
    if (!busy) {
      setGenElapsedSec(0);
      return;
    }
    const started = Date.now();
    const id = window.setInterval(() => {
      setGenElapsedSec(Math.floor((Date.now() - started) / 1000));
    }, 250);
    return () => window.clearInterval(id);
  }, [busy]);

  const jobsApiRef = useRef<ReturnType<typeof useEngineJobs> | null>(null);
  const jobsApi = useEngineJobs(client, (job) => {
    void softRefresh();
    if (job.kind === "install" && DOWNLOADABLE.has(job.engineName)) {
      void (async () => {
        const api = jobsApiRef.current;
        try {
          api?.dismissJob(`install:${job.engineName}`);
          const eng = await client.listEngines();
          const info = eng.engines.find((e) => e.name === job.engineName);
          if (!info || info.downloaded) {
            setMeta(`${job.displayName} ready.`);
            return;
          }
          await api?.startJob("download", job.engineName, job.displayName);
          setJobSheet(null);
          setMeta(`Downloading ${job.displayName}…`);
        } catch (e) {
          setError(e instanceof Error ? e.message : String(e));
        }
      })();
    } else if (job.kind === "install") {
      setMeta(`${job.displayName} ready.`);
    } else if (job.kind === "download") {
      if (ASR_DOWNLOADABLE.has(job.engineName)) {
        setAsrEpoch((n) => n + 1);
        void (async () => {
          try {
            const st = await client.asrStatus();
            setAsrEngines(st.engines);
            setAsrActive(st.active);
          } catch {
            /* ignore */
          }
        })();
      } else {
        setMeta(`${job.displayName} ready.`);
      }
    } else if (job.kind === "delete-weights") {
      if (ASR_DOWNLOADABLE.has(job.engineName)) {
        setAsrEpoch((n) => n + 1);
        void (async () => {
          try {
            const st = await client.asrStatus();
            setAsrEngines(st.engines);
            setAsrActive(st.active);
          } catch {
            /* ignore */
          }
        })();
      } else if (INSTALLABLE.has(job.engineName)) {
        // One Delete removes weights then the env.
        void (async () => {
          const api = jobsApiRef.current;
          try {
            api?.dismissJob(`delete-weights:${job.engineName}`);
            const eng = await client.listEngines();
            const info = eng.engines.find((e) => e.name === job.engineName);
            if (!info?.installed) return;
            await api?.startJob("uninstall", job.engineName, job.displayName);
            setJobSheet(null);
          } catch (e) {
            setError(e instanceof Error ? e.message : String(e));
          }
        })();
      }
    } else if (job.kind === "uninstall") {
      /* softRefresh already ran */
    }
  });
  jobsApiRef.current = jobsApi;

  useEffect(() => {
    let cancelled = false;
    void (async () => {
      for (const e of engines) {
        if (!DOWNLOADABLE.has(e.name) || e.downloaded || !e.installed) continue;
        try {
          const s = await client.getDownloadStatus(e.name);
          if (cancelled) return;
          // Global downloader — only adopt the engine that is actually active.
          if (s.state === "downloading" && s.engine === e.name) {
            jobsApi.adoptDownload(e.name, e.display_name);
          }
        } catch {
          /* ignore */
        }
      }
      for (const e of asrEngines) {
        if (!ASR_DOWNLOADABLE.has(e.name) || e.downloaded) continue;
        try {
          const s = await client.getDownloadStatus(e.name);
          if (cancelled) return;
          if (s.state === "downloading" && s.engine === e.name) {
            jobsApi.adoptDownload(e.name, e.display_name);
          }
        } catch {
          /* ignore */
        }
      }
    })();
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [
    engines.map((e) => `${e.name}:${e.downloaded}`).join("|"),
    asrEngines.map((e) => `${e.name}:${e.downloaded}`).join("|"),
  ]);

  const downloadCount =
    jobsApi.downloadRunningJobs.length + jobsApi.downloadQueuedJobs.length;
  const downloadActive = jobsApi.downloadRunningJobs.length > 0;

  const openDownloads = useCallback(() => {
    setDownloadsOpen(true);
  }, []);

  useEffect(() => {
    onDownloadsChromeChange?.({
      count: downloadCount,
      active: downloadActive,
      open: openDownloads,
    });
  }, [downloadCount, downloadActive, openDownloads, onDownloadsChromeChange]);

  const switchEngine = useCallback(
    async (name: string) => {
      if (busyRef.current) return;
      if (name === activeEngine) {
        setManagerOpen(false);
        return;
      }
      const target = engines.find((e) => e.name === name);
      if (target && engineNeedsDownload(target)) {
        const kind = engineDownloadJobKind(target) ?? "download";
        void jobsApi.startJob(kind, name, target.display_name);
        setDownloadsOpen(true);
        return;
      }

      setSwitchingTo(name);
      setError(null);
      setMeta(`Switching to ${target?.display_name ?? name}…`);
      playerRef.current.stop();
      setLoadedTakeId(null);
      setPlayerTakeId(null);
      try {
        await client.activateEngine(name);
        if (target?.downloaded) {
          setMeta(`Loading ${target.display_name}…`);
          try {
            await client.loadEngine(name);
          } catch {
            /* synth will retry */
          }
        }
        await softRefresh();
        setManagerOpen(false);
        setMeta(`Switched to ${target?.display_name ?? name}`);
      } catch (e) {
        setError(e instanceof Error ? e.message : String(e));
      } finally {
        setSwitchingTo(null);
      }
    },
    [activeEngine, client, engines, jobsApi, softRefresh],
  );

  const refreshAsr = useCallback(async () => {
    try {
      const st = await client.asrStatus();
      setAsrEngines(st.engines);
      setAsrActive(st.active);
    } catch {
      /* STT may be unavailable during early boot */
    }
  }, [client]);

  const openModelsForEngine = useCallback(
    (engineName: string) => {
      if (isAsrJobEngine(engineName)) {
        void refreshAsr();
        setMode("stt");
        setAsrManagerOpen(true);
        setManagerOpen(false);
      } else {
        setMode("tts");
        setManagerOpen(true);
        setAsrManagerOpen(false);
      }
    },
    [refreshAsr],
  );

  const switchAsr = useCallback(
    async (name: string) => {
      if (sttBusy) return;
      if (name === asrActive) {
        setAsrManagerOpen(false);
        return;
      }
      const target = asrEngines.find((e) => e.name === name);
      if (target && asrNeedsWeightDownload(target)) {
        void jobsApi.startJob("download", name, target.display_name);
        setDownloadsOpen(true);
        return;
      }
      setAsrSwitchingTo(name);
      setError(null);
      try {
        const st = await client.activateAsr(name);
        setAsrEngines(st.engines);
        setAsrActive(st.active);
        setAsrEpoch((n) => n + 1);
        setAsrManagerOpen(false);
      } catch (e) {
        setError(e instanceof Error ? e.message : String(e));
      } finally {
        setAsrSwitchingTo(null);
      }
    },
    [asrActive, asrEngines, client, jobsApi, sttBusy],
  );

  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        await refresh(client);
        if (!cancelled) await refreshAsr();
      } catch (e) {
        if (!cancelled) {
          setError(e instanceof Error ? e.message : String(e));
          setBooting(false);
        }
      }
    })();
    return () => {
      cancelled = true;
      playerRef.current.stop();
    };
  }, [client, refresh, refreshAsr]);

  const activeInfo = engines.find((e) => e.name === activeEngine) ?? null;
  const asrInfo =
    asrEngines.find((e) => e.name === asrActive) ??
    asrEngines.find((e) => e.active) ??
    null;
  const supportsCloning = activeInfo?.supports_voice_cloning ?? false;
  const cfgHints = getCfgHints(activeEngine);
  const filterByLang = isFilterLangEngine(activeEngine);
  const synthLang = isSynthLangEngine(
    activeEngine,
    activeInfo?.languages.length ?? 0,
  );
  const isChatterbox = activeEngine === "chatterbox";
  const isVoxcpm = activeEngine === "voxcpm";
  const isQwen = activeEngine === "qwen";
  const isKokoro = activeEngine === "kokoro";
  const showCfg = !cfgHints.noop;

  /** Speech language driving TTS editor direction (rtl for ur/ar/he/…). */
  const ttsLangCode = useMemo(() => {
    if (synthLang && synthLanguage.trim()) return synthLanguage.trim();
    if (filterByLang && langFilter !== "all") return langFilter;
    return "";
  }, [synthLang, synthLanguage, filterByLang, langFilter]);

  const ttsSpeech = useSpeechFieldUi({ language: ttsLangCode, text });

  const displayedVoices = useMemo(() => {
    const base = voices.filter((v) =>
      voiceUsableByEngine(v, activeEngine, supportsCloning),
    );
    let list = base;
    if (filterByLang && langFilter !== "all") {
      const needle = langFilter.toLowerCase();
      list = base.filter((v) => (v.language ?? "").toLowerCase() === needle);
    } else if (synthLang) {
      // Prefer voices tagged for the active speech language (Urdu refs first).
      const prefer = (
        synthLanguage.trim() ||
        inferLanguageFromText(text) ||
        ""
      ).toLowerCase();
      if (prefer) {
        list = [...base].sort((a, b) => {
          const aHit = (a.language ?? "").toLowerCase() === prefer ? 0 : 1;
          const bHit = (b.language ?? "").toLowerCase() === prefer ? 0 : 1;
          return aHit - bHit;
        });
      }
    }
    return list;
  }, [
    voices,
    activeEngine,
    supportsCloning,
    langFilter,
    filterByLang,
    synthLang,
    synthLanguage,
    text,
  ]);

  const filterLanguages = useMemo(() => {
    if (!filterByLang) return [];
    if (activeInfo?.languages.length) return activeInfo.languages;
    // Fallback if engine languages are missing: distinct voice language codes.
    const codes = new Set<string>();
    for (const v of voices) {
      if (voiceUsableByEngine(v, activeEngine, supportsCloning) && v.language) {
        codes.add(v.language.toLowerCase());
      }
    }
    return Array.from(codes)
      .sort()
      .map((code) => ({ code, label: code }));
  }, [filterByLang, activeInfo, voices, activeEngine, supportsCloning]);

  useEffect(() => {
    if (langFilter === "all") return;
    if (!filterLanguages.some((l) => l.code === langFilter)) {
      setLangFilter("all");
    }
  }, [filterLanguages, langFilter]);

  useEffect(() => {
    busyRef.current = busy;
    if (busy) {
      setSampleOpen(false);
      voicePreviewRef.current?.pause();
      setVoicePreviewId(null);
    }
  }, [busy]);

  useEffect(() => {
    return () => {
      synthAbortRef.current?.abort();
    };
  }, []);

  useEffect(() => {
    if (busy) return;
    if (displayedVoices.length === 0) {
      setVoiceId(null);
      return;
    }
    setVoiceId((prev) => {
      if (prev && displayedVoices.some((v) => v.id === prev)) return prev;
      return displayedVoices[0]?.id ?? null;
    });
  }, [displayedVoices, busy]);

  const selected = displayedVoices.find((v) => v.id === voiceId) ?? null;
  const chars = text.length;
  const words = wordCount(text);
  const est = estimateGenerationSec({
    engineName: activeEngine,
    text,
    device,
    kokoroSpeed,
    voxQuality: quality,
  });

  const generate = async () => {
    if (!voiceId || !text.trim() || busyRef.current) return;
    if (
      selected &&
      !voiceUsableByEngine(selected, activeEngine, supportsCloning)
    ) {
      const alts = enginesForVoice(selected, engines);
      const hint =
        alts.length > 0
          ? ` Switch to ${alts.map((e) => e.display_name).join(", ")} to use this voice.`
          : " Open Voices to pick a compatible engine.";
      setError(
        `Voice "${selected.name}" isn’t supported by ${activeInfo?.display_name ?? activeEngine}.${hint}`,
      );
      return;
    }

    // Snapshot inputs for this request — ignore late results from older runs.
    const requestId = ++genRequestIdRef.current;
    const script = text.trim();
    const requestVoiceId = voiceId;
    const requestVoiceName = selected?.name ?? "Voice";
    const requestEngine = activeEngine ?? "engine";
    const requestCfg = cfg;
    const requestExaggeration = exaggeration;
    const requestSynthLanguage = synthLanguage;
    const resolvedSynthLanguage =
      requestSynthLanguage.trim() || inferLanguageFromText(script) || "";
    const requestQuality = quality;
    const requestKokoroSpeed = kokoroSpeed;
    const requestQwen = { ...qwenParams };

    if (
      synthLang &&
      resolvedSynthLanguage === "ur" &&
      selected &&
      (selected.language ?? "en").toLowerCase().split("-")[0] === "en" &&
      !urduVoiceTipShownRef.current
    ) {
      urduVoiceTipShownRef.current = true;
      pushToast({
        title: "Tip for clearer Urdu",
        body: "Clone a short native Urdu clip in Voices — English references often sound unnatural with Urdu-FT.",
        tone: "info",
      });
    }

    synthAbortRef.current?.abort();
    const abort = new AbortController();
    synthAbortRef.current = abort;

    // Keep current playback untouched while synthesizing; swap to the
    // new take only after generation finishes.
    busyRef.current = true;
    setBusy(true);
    setSampleOpen(false);
    setManagerOpen(false);
    setGenElapsedSec(0);
    setError(null);
    const onCpu = (device ?? "").toLowerCase().includes("cpu");
    setMeta(onCpu ? "Running on CPU — keep waiting…" : "Synthesizing…");
    try {
      const result = await client.synthesize(
        script,
        [{ name: "Speaker 1", voice: requestVoiceId }],
        {
          signal: abort.signal,
          ...(showCfg && !isChatterbox ? { cfgScale: requestCfg } : {}),
          ...(isChatterbox
            ? { cfgWeight: requestCfg, exaggeration: requestExaggeration }
            : {}),
          ...(synthLang && resolvedSynthLanguage
            ? { languageId: resolvedSynthLanguage }
            : {}),
          ...(isVoxcpm
            ? {
                inferenceSteps: QUALITY_TIMESTEPS[requestQuality],
                cfgScale: requestCfg,
              }
            : {}),
          ...(isKokoro ? { speed: requestKokoroSpeed } : {}),
          ...(isQwen
            ? {
                temperature: requestQwen.temperature,
                topP: requestQwen.topP,
                topK: requestQwen.topK,
                repetitionPenalty: requestQwen.repetitionPenalty,
              }
            : {}),
        },
      );
      if (
        requestId !== genRequestIdRef.current ||
        abort.signal.aborted ||
        !busyRef.current
      ) {
        return;
      }
      const durationSec =
        result.durationSec > 0
          ? result.durationSec
          : result.audioData.byteLength / (result.sampleRate * 2);
      const hash = result.cacheHash;
      if (hash) {
        audioBytesRef.current.set(hash, result.audioData);
      }
      await refreshTakes();
      if (requestId !== genRequestIdRef.current || abort.signal.aborted) {
        return;
      }
      const takeForSession: GenerationTake = {
        id: hash ?? `session-${Date.now()}`,
        text: script,
        name:
          script.split(/\s+/).slice(0, 6).join(" ").slice(0, 48) ||
          "Generation",
        voiceName: requestVoiceName,
        voiceId: requestVoiceId,
        engineName: requestEngine,
        durationSec,
        sampleRate: result.sampleRate,
        createdAt: Date.now(),
        sizeBytes: result.audioData.byteLength,
        cacheHit: result.cacheHit,
      };
      if (!hash) {
        audioBytesRef.current.set(takeForSession.id, result.audioData);
      }
      setSessionTakes((prev) => {
        const next = [
          takeForSession,
          ...prev.filter((t) => t.id !== takeForSession.id),
        ];
        return next.slice(0, 30);
      });

      // Select + load the new take only after generation (may replace playhead).
      await playerRef.current.load(result.audioData, result.sampleRate);
      if (requestId !== genRequestIdRef.current || abort.signal.aborted) {
        return;
      }
      setLoadedTakeId(takeForSession.id);
      setPlayerTakeId(takeForSession.id);
      if (mode !== "player") setGlobalBarOpen(true);

      setMeta(`${(result.inferenceMs / 1000).toFixed(1)}s`);
      void softRefresh();
    } catch (e) {
      if (abort.signal.aborted || requestId !== genRequestIdRef.current) {
        return;
      }
      const msg = e instanceof Error ? e.message : String(e);
      const lower = msg.toLowerCase();
      if (lower.includes("abort") || lower.includes("cancel")) return;
      setError(msg);
      setMeta(null);
    } finally {
      if (requestId === genRequestIdRef.current) {
        busyRef.current = false;
        setBusy(false);
        if (synthAbortRef.current === abort) {
          synthAbortRef.current = null;
        }
      }
    }
  };

  const cancelGenerate = useCallback(() => {
    if (!busyRef.current) return;
    // Invalidate this run so late audio cannot land in the UI.
    genRequestIdRef.current += 1;
    const abort = synthAbortRef.current;
    synthAbortRef.current = null;
    abort?.abort();
    void client.cancelSynthesize().catch(() => {
      /* best-effort; AbortController already unlocks the UI */
    });
    busyRef.current = false;
    setBusy(false);
    setError(null);
    setMeta("Cancelled");
  }, [client]);

  const applySample = (script: (typeof SAMPLE_SCRIPTS)[number]) => {
    if (busyRef.current) return;
    setText(script.text);
    setError(null);
    setSampleOpen(false);
  };

  const toggleVoicePreview = useCallback(
    async (voice: Voice) => {
      if (!client || !voiceHasSampleAudio(voice)) return;
      if (voicePreviewId === voice.id) {
        voicePreviewRef.current?.pause();
        setVoicePreviewId(null);
        return;
      }
      setVoicePreviewBusy(voice.id);
      try {
        const { data } = await client.fetchVoiceAudio(voice.id);
        if (!voicePreviewRef.current) voicePreviewRef.current = new WavPlayer();
        const preview = voicePreviewRef.current;
        preview.pause();
        await preview.load(data, voice.sample_rate ?? 24000);
        preview.onEnded(() => setVoicePreviewId(null));
        await preview.play();
        setVoicePreviewId(voice.id);
      } catch (e) {
        pushToast({
          title: "Preview failed",
          body: e instanceof Error ? e.message : String(e),
          tone: "error",
        });
      } finally {
        setVoicePreviewBusy(null);
      }
    },
    [client, voicePreviewId, pushToast],
  );

  const togglePlay = async () => {
    const player = playerRef.current;
    if (player.isPlaying) {
      player.pause();
      return;
    }
    await player.play();
  };

  const selectPlayerTake = async (id: string) => {
    const take = findTake(id);
    if (!take) return;
    if (loadedTakeId !== id) {
      await ensureTakeLoaded(take);
    }
    setPlayerTakeId(id);
  };

  const downloadTakeById = async (id: string) => {
    const take = findTake(id);
    if (!take) return;
    try {
      let bytes = audioBytesRef.current.get(id);
      if (!bytes) {
        bytes = await client.fetchCacheAudio(id);
        audioBytesRef.current.set(id, bytes);
      }
      const filename = takeFilename(take);
      downloadBlob(bytes, filename);
      pushToast({
        title: "Saved",
        body: filename,
        action: {
          label: "Open folder",
          onClick: () => {
            void desktopApi.openDownloadsFolder().catch(() => {
              /* ignore if invoke fails in browser preview */
            });
          },
        },
      });
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  };

  const requestDeleteTake = (id: string) => {
    const take = takes.find((t) => t.id === id);
    if (take) setDeleteTarget(take);
  };

  const confirmDeleteTake = async () => {
    const take = deleteTarget;
    if (!take) return;
    setDeleteBusy(true);
    try {
      await client.deleteCacheEntry(take.id);
      audioBytesRef.current.delete(take.id);
      setSessionTakes((prev) => prev.filter((t) => t.id !== take.id));
      if (playerTakeId === take.id) setPlayerTakeId(null);
      if (loadedTakeId === take.id) {
        playerRef.current.stop();
        setLoadedTakeId(null);
      }
      setDeleteTarget(null);
      await refreshTakes();
      pushToast({
        title: "Deleted",
        body: "Removed from the studio cache.",
        tone: "info",
      });
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setDeleteBusy(false);
    }
  };

  const playTakeFromList = async (id: string) => {
    const take = findTake(id);
    if (!take) return;
    if (loadedTakeId === id && playerRef.current.isPlaying) {
      playerRef.current.pause();
      return;
    }
    setPlayerTakeId(id);
    await ensureTakeLoaded(take);
    await playerRef.current.play();
  };

  const skipPlayerTake = async (delta: -1 | 1) => {
    const playlist =
      mode === "player"
        ? takes
        : sessionTakes.length > 0
          ? sessionTakes
          : takes;
    if (playlist.length === 0) return;
    const currentId = playerTakeId ?? loadedTakeId;
    const idx = playlist.findIndex((t) => t.id === currentId);
    if (idx < 0) {
      await selectPlayerTake(playlist[0].id);
      return;
    }
    const wrap =
      playbackPrefsRef.current.repeatMode === "all" && playlist.length > 1;
    let nextIdx = idx + delta;
    if (wrap) {
      nextIdx = (idx + delta + playlist.length) % playlist.length;
    } else {
      nextIdx = Math.max(0, Math.min(playlist.length - 1, idx + delta));
    }
    const next = playlist[nextIdx];
    if (!next || next.id === currentId) return;
    const wasPlaying = playerRef.current.isPlaying;
    await selectPlayerTake(next.id);
    if (wasPlaying) await playerRef.current.play();
  };

  naturalEndRef.current = () => {
    void (async () => {
      const { repeatMode: rm, autoplayNext: ap } = playbackPrefsRef.current;
      if (rm === "one") {
        await playerRef.current.play();
        return;
      }

      const playlist =
        mode === "player"
          ? takes
          : sessionTakes.length > 0
            ? sessionTakes
            : takes;
      const currentId = playerTakeId ?? loadedTakeId;
      const shouldAdvance = rm === "all" || ap;

      if (shouldAdvance && playlist.length > 0 && currentId) {
        const idx = playlist.findIndex((t) => t.id === currentId);
        if (idx >= 0) {
          let nextIdx = idx + 1;
          if (nextIdx >= playlist.length) {
            if (rm === "all") nextIdx = 0;
            else return;
          }
          if (nextIdx === idx) {
            await playerRef.current.play();
            return;
          }
          const next = playlist[nextIdx];
          if (next) {
            setPlayerTakeId(next.id);
            await ensureTakeLoaded(next);
            await playerRef.current.play();
          }
        }
      }
    })();
  };

  const transportPlaylist =
    mode === "player" ? takes : sessionTakes.length > 0 ? sessionTakes : takes;
  const transportIndex = transportPlaylist.findIndex(
    (t) => t.id === (playerTakeId ?? loadedTakeId),
  );
  const wrapNav = repeatMode === "all" && transportPlaylist.length > 1;
  const canPrev = wrapNav || transportIndex > 0;
  const canNext =
    wrapNav ||
    (transportIndex >= 0 && transportIndex < transportPlaylist.length - 1);

  const matchedSample = useMemo(() => {
    const normalized = text.trim();
    if (!normalized) return null;
    return SAMPLE_SCRIPTS.find((s) => s.text.trim() === normalized) ?? null;
  }, [text]);

  const playerTake = (playerTakeId ? findTake(playerTakeId) : null) ?? null;
  const nowPlayingTake =
    (loadedTakeId ? findTake(loadedTakeId) : null) ?? playerTake;

  // Open the global dock when playback starts off the Player screen;
  // hide immediately when entering Player (it has its own transport).
  useEffect(() => {
    if (mode === "player") {
      setGlobalBarOpen(false);
      return;
    }
    if (playerUi.playing && nowPlayingTake) {
      setGlobalBarOpen(true);
    }
  }, [mode, playerUi.playing, nowPlayingTake]);

  useEffect(() => {
    if (mode !== "player" || takes.length === 0) return;
    if (playerTakeId && findTake(playerTakeId)) return;
    void selectPlayerTake(takes[0].id);
  }, [mode, takes, playerTakeId, findTake]);

  if (booting) {
    return <BootScreen tone="connecting" />;
  }

  if (error && voices.length === 0 && !busy) {
    return (
      <div className="flex h-full flex-col items-center justify-center gap-4 p-6 text-center">
        <div className="panel max-w-md p-6">
          <div className="text-[14px] font-medium text-[var(--color-fg)]">
            Backend not reachable
          </div>
          <p className="mt-2 text-[13px] leading-relaxed text-[var(--color-muted)]">
            {error}
          </p>
          <Button
            className="mt-4"
            icon={ArrowsClockwise}
            onClick={() => void refresh(client)}
          >
            Retry
          </Button>
        </div>
      </div>
    );
  }

  const ttsWorkspace = isTtsWorkspace(mode);
  const ttsTabIdx = TTS_TABS.findIndex((t) => t.id === mode);

  const navItems: {
    id: string;
    label: string;
    icon: typeof Waveform;
    active?: boolean;
    disabled?: boolean;
    onClick?: () => void;
  }[] = [
    {
      id: "tts",
      label: "Text to speech",
      icon: Waveform,
      active: ttsWorkspace,
      onClick: () => setMode("tts"),
    },
    {
      id: "stt",
      label: "Speech to text",
      icon: Microphone,
      active: mode === "stt",
      onClick: () => setMode("stt"),
    },
    {
      id: "dictation",
      label: "Dictation",
      icon: Keyboard,
      active: mode === "dictation",
      onClick: () => setMode("dictation"),
    },
    {
      id: "settings",
      label: "Settings",
      icon: GearSix,
      active: mode === "settings",
      onClick: () => setMode("settings"),
    },
  ];

  return (
    <div className="flex h-full min-h-0 flex-col bg-[var(--color-bg)]">
      <div className="flex min-h-0 flex-1 overflow-hidden p-3 pt-3">
        {/* —— Left nav —— */}
        <AnimatePresence initial={false}>
          {!navCollapsed ? (
            <motion.div
              key="studio-nav"
              initial={
                reduceMotion
                  ? false
                  : { width: 0, opacity: 0, x: -28, marginRight: 0 }
              }
              animate={{
                width: STUDIO_NAV_WIDTH,
                opacity: 1,
                x: 0,
                marginRight: 12,
              }}
              exit={
                reduceMotion
                  ? { width: 0, opacity: 0, marginRight: 0 }
                  : { width: 0, opacity: 0, x: -28, marginRight: 0 }
              }
              transition={
                reduceMotion ? { duration: 0.01 } : studioRailTransition
              }
              className="flex min-h-0 shrink-0 flex-col overflow-hidden"
            >
              <aside className="flex h-full min-h-0 w-[220px] flex-col rounded-[var(--radius-xl)] bg-[var(--color-surface)] p-4">
                <div className="mb-6 flex items-center gap-2 px-1">
                  <img
                    src="/logo.svg"
                    alt=""
                    width={32}
                    height={32}
                    className="h-8 w-8 shrink-0 rounded-full shadow-[0_0_0_1px_var(--color-border)]"
                    draggable={false}
                  />
                  <span className="min-w-0 flex-1 truncate text-[15px] font-semibold tracking-tight text-[var(--color-fg)]">
                    Sonora
                  </span>
                  <button
                    type="button"
                    onClick={() => onNavCollapsedChange(true)}
                    title="Hide sidebar"
                    aria-label="Hide sidebar"
                    className="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-[8px] text-[var(--color-faint)] transition-colors hover:bg-[var(--color-inset)] hover:text-[var(--color-fg)]"
                  >
                    <SidebarSimple size={16} weight="bold" />
                  </button>
                </div>

                <nav className="flex flex-col gap-1">
                  {navItems.map((item) => {
                    const Icon = item.icon;
                    return (
                      <button
                        key={item.id}
                        type="button"
                        className="nav-pill"
                        data-active={item.active ? "true" : "false"}
                        disabled={item.disabled}
                        onClick={item.onClick}
                        title={item.disabled ? "Coming soon" : undefined}
                      >
                        <Icon
                          size={18}
                          weight={item.active ? "fill" : "regular"}
                        />
                        {item.label}
                      </button>
                    );
                  })}
                </nav>

                <div className="mt-auto space-y-3 pt-6">
                  {ttsWorkspace ? (
                    <button
                      type="button"
                      onClick={() => {
                        if (busy) return;
                        setManagerOpen(true);
                      }}
                      disabled={busy}
                      className="group w-full rounded-[14px] border border-[var(--color-border)] bg-[var(--color-inset)] px-3 py-3 text-left transition-colors hover:border-[var(--color-border-strong)] hover:bg-[var(--color-surface-2)] disabled:pointer-events-none disabled:opacity-50"
                      title={
                        busy ? "Wait for generation to finish" : "Change model"
                      }
                    >
                      <div className="flex items-start gap-2">
                        <div className="min-w-0 flex-1">
                          <div className="truncate text-[13px] font-semibold tracking-tight text-[var(--color-fg)]">
                            {activeInfo?.display_name ?? "No engine"}
                          </div>
                          <div className="mt-1 flex flex-wrap items-center gap-x-1.5 gap-y-0.5 text-[11px] text-[var(--color-faint)]">
                            <span
                              className={cn(
                                "inline-flex items-center gap-1",
                                activeInfo?.loaded
                                  ? "text-[var(--color-success)]"
                                  : "text-[var(--color-muted)]",
                              )}
                            >
                              <span
                                className={cn(
                                  "h-1.5 w-1.5 rounded-full",
                                  switchingTo
                                    ? "animate-pulse bg-[var(--color-accent)]"
                                    : activeInfo?.loaded
                                      ? "bg-[var(--color-success)]"
                                      : "bg-[var(--color-faint)]",
                                )}
                              />
                              {switchingTo
                                ? "Switching…"
                                : activeInfo?.loaded
                                  ? "Loaded"
                                  : activeInfo
                                    ? "Ready"
                                    : "None"}
                            </span>
                            <span className="opacity-40">·</span>
                            <span>
                              {device?.toLowerCase().includes("cuda")
                                ? "GPU"
                                : device?.toLowerCase().includes("cpu")
                                  ? "CPU"
                                  : device?.toLowerCase().includes("mps")
                                    ? "Apple GPU"
                                    : "Local"}
                            </span>
                            {activeInfo?.sample_rate ? (
                              <>
                                <span className="opacity-40">·</span>
                                <span>
                                  {(activeInfo.sample_rate / 1000).toFixed(
                                    activeInfo.sample_rate % 1000 === 0 ? 0 : 1,
                                  )}
                                  kHz
                                </span>
                              </>
                            ) : null}
                          </div>
                          {activeInfo?.description ? (
                            <p className="mt-1.5 line-clamp-2 text-[11px] leading-snug text-[var(--color-faint)]">
                              {activeInfo.description}
                            </p>
                          ) : null}
                          <div className="mt-2 flex flex-wrap gap-1">
                            {activeInfo?.supports_voice_cloning ? (
                              <span className="rounded-full bg-[var(--color-surface-2)] px-1.5 py-0.5 text-[10px] text-[var(--color-muted)]">
                                Clone
                              </span>
                            ) : null}
                            {activeInfo && activeInfo.languages.length > 0 ? (
                              <span className="rounded-full bg-[var(--color-surface-2)] px-1.5 py-0.5 text-[10px] text-[var(--color-muted)]">
                                {activeEngine === "omnivoice"
                                  ? "600+ lang"
                                  : `${activeInfo.languages.length} lang${
                                      activeInfo.languages.length === 1
                                        ? ""
                                        : "s"
                                    }`}
                              </span>
                            ) : null}
                            {activeInfo?.license ? (
                              <span className="rounded-full bg-[var(--color-surface-2)] px-1.5 py-0.5 text-[10px] text-[var(--color-muted)]">
                                {activeInfo.license}
                              </span>
                            ) : null}
                          </div>
                        </div>
                        <CaretRight
                          size={14}
                          className="mt-0.5 shrink-0 text-[var(--color-faint)] transition-colors group-hover:text-[var(--color-fg)]"
                        />
                      </div>
                    </button>
                  ) : null}

                  {mode === "stt" || mode === "dictation" ? (
                    <button
                      type="button"
                      onClick={() => {
                        if (sttBusy) return;
                        void refreshAsr();
                        setAsrManagerOpen(true);
                      }}
                      disabled={sttBusy}
                      className="group w-full rounded-[14px] border border-[var(--color-border)] bg-[var(--color-inset)] px-3 py-3 text-left transition-colors hover:border-[var(--color-border-strong)] hover:bg-[var(--color-surface-2)] disabled:pointer-events-none disabled:opacity-50"
                      title={
                        sttBusy
                          ? "Wait for transcription to finish"
                          : "Change STT model"
                      }
                    >
                      <div className="flex items-start gap-2">
                        <div className="min-w-0 flex-1">
                          <div className="truncate text-[13px] font-semibold tracking-tight text-[var(--color-fg)]">
                            {asrInfo?.display_name ?? "No STT model"}
                          </div>
                          <div className="mt-1 flex flex-wrap items-center gap-x-1.5 gap-y-0.5 text-[11px] text-[var(--color-faint)]">
                            <span
                              className={cn(
                                "inline-flex items-center gap-1",
                                asrInfo?.loaded
                                  ? "text-[var(--color-success)]"
                                  : asrInfo?.downloaded
                                    ? "text-[var(--color-muted)]"
                                    : "text-[var(--color-faint)]",
                              )}
                            >
                              <span
                                className={cn(
                                  "h-1.5 w-1.5 rounded-full",
                                  asrSwitchingTo
                                    ? "animate-pulse bg-[var(--color-accent)]"
                                    : asrInfo?.loaded
                                      ? "bg-[var(--color-success)]"
                                      : asrInfo?.downloaded
                                        ? "bg-[var(--color-faint)]"
                                        : "bg-[var(--color-faint)]/50",
                                )}
                              />
                              {asrSwitchingTo
                                ? "Switching…"
                                : asrInfo?.loaded
                                  ? "Loaded"
                                  : asrInfo?.downloaded
                                    ? "Ready"
                                    : asrInfo
                                      ? "Download"
                                      : "None"}
                            </span>
                            <span className="opacity-40">·</span>
                            <span>
                              {device?.toLowerCase().includes("cuda")
                                ? "GPU"
                                : device?.toLowerCase().includes("cpu")
                                  ? "CPU"
                                  : device?.toLowerCase().includes("mps")
                                    ? "Apple GPU"
                                    : "Local"}
                            </span>
                            <span className="opacity-40">·</span>
                            <span>16 kHz</span>
                          </div>
                          {asrInfo?.description ? (
                            <p className="mt-1.5 line-clamp-2 text-[11px] leading-snug text-[var(--color-faint)]">
                              {asrInfo.description}
                              {asrInfo.size ? ` ${asrInfo.size}` : ""}
                            </p>
                          ) : null}
                          <div className="mt-2 flex flex-wrap gap-1">
                            {asrInfo?.tier ? (
                              <span className="rounded-full bg-[var(--color-surface-2)] px-1.5 py-0.5 text-[10px] text-[var(--color-muted)]">
                                {ASR_TIER_LABEL[asrInfo.tier] ?? asrInfo.tier}
                              </span>
                            ) : null}
                            {asrInfo && asrInfo.languages.length > 0 ? (
                              <span className="rounded-full bg-[var(--color-surface-2)] px-1.5 py-0.5 text-[10px] text-[var(--color-muted)]">
                                {asrInfo.languages.length} lang
                                {asrInfo.languages.length === 1 ? "" : "s"}
                              </span>
                            ) : null}
                            {asrInfo?.license ? (
                              <span className="rounded-full bg-[var(--color-surface-2)] px-1.5 py-0.5 text-[10px] text-[var(--color-muted)]">
                                {asrInfo.license}
                              </span>
                            ) : null}
                          </div>
                        </div>
                        <CaretRight
                          size={14}
                          className="mt-0.5 shrink-0 text-[var(--color-faint)] transition-colors group-hover:text-[var(--color-fg)]"
                        />
                      </div>
                    </button>
                  ) : null}
                </div>
              </aside>
            </motion.div>
          ) : null}
        </AnimatePresence>

        <div className="flex min-h-0 min-w-0 flex-1 flex-col">
          <AnimatePresence mode="wait" initial={false}>
            {mode === "stt" ? (
              <SttScreen
                key="stt"
                client={client}
                pendingTake={sttPendingTake}
                onConsumePendingTake={() => setSttPendingTake(null)}
                onOpenAsrManager={() => {
                  void refreshAsr();
                  setAsrManagerOpen(true);
                }}
                asrEpoch={asrEpoch}
                onBusyChange={setSttBusy}
                onToast={(t) => pushToast(t)}
              />
            ) : mode === "dictation" ? (
              <DictationScreen
                key="dictation"
                asrModels={asrEngines.map((e) => ({
                  name: e.name,
                  display_name: e.display_name,
                  downloaded: e.downloaded,
                }))}
                asrLanguages={asrInfo?.languages ?? []}
              />
            ) : mode === "settings" ? (
              <SettingsScreen key="settings" backendUrl={backendUrl} />
            ) : (
              <StudioFade
                key="tts-workspace"
                id="tts-workspace"
                className="flex min-h-0 min-w-0 flex-1 flex-col gap-3"
              >
                <header className="flex flex-wrap items-center justify-between gap-3 rounded-[var(--radius-xl)] bg-[var(--color-surface)] px-5 py-3.5">
                  <div className="min-w-0">
                    <h1 className="text-[16px] font-semibold tracking-tight text-[var(--color-fg)]">
                      Text to speech
                    </h1>
                    <p className="mt-0.5 text-[12px] text-[var(--color-muted)]">
                      {mode === "player"
                        ? "Replay and export your recent takes."
                        : mode === "voices"
                          ? "Manage and pick voices for generation."
                          : "Write a script, pick a voice, and generate."}
                    </p>
                  </div>
                  <div
                    role="tablist"
                    aria-label="Text to speech tools"
                    className="relative flex w-full max-w-[360px] flex-row items-stretch rounded-[12px] bg-[var(--color-inset)] p-1 sm:w-auto sm:min-w-[320px]"
                  >
                    <div
                      aria-hidden
                      className="pointer-events-none absolute top-1 bottom-1 rounded-[9px] bg-[var(--color-surface)] shadow-[0_1px_2px_rgba(0,0,0,0.12)] transition-[left] duration-200 ease-out"
                      style={{
                        left: `calc(0.25rem + ${Math.max(0, ttsTabIdx)} * ((100% - 0.5rem) / 3))`,
                        width: "calc((100% - 0.5rem) / 3)",
                      }}
                    />
                    {TTS_TABS.map(({ id, label, icon: Icon }) => {
                      const active = mode === id;
                      return (
                        <button
                          key={id}
                          type="button"
                          role="tab"
                          aria-selected={active}
                          onClick={() => setMode(id)}
                          className={cn(
                            "relative z-[1] flex min-w-0 flex-1 flex-row items-center justify-center gap-1.5 rounded-[9px] px-2.5 py-2 text-[12px] font-medium transition-colors",
                            active
                              ? "text-[var(--color-fg)]"
                              : "text-[var(--color-muted)] hover:text-[var(--color-fg)]",
                          )}
                        >
                          <Icon
                            size={14}
                            weight={active ? "fill" : "regular"}
                          />
                          <span>{label}</span>
                          {id === "player" && takes.length > 0 ? (
                            <span
                              className={cn(
                                "ml-0.5 rounded-full px-1.5 py-px font-mono text-[10px] tabular-nums",
                                active
                                  ? "bg-[var(--color-inset)] text-[var(--color-muted)]"
                                  : "bg-[var(--color-surface)] text-[var(--color-faint)]",
                              )}
                            >
                              {takes.length}
                            </span>
                          ) : null}
                        </button>
                      );
                    })}
                  </div>
                </header>

                <div className="flex min-h-0 flex-1 overflow-hidden">
                  {/* —— Center editor —— */}
                  <section className="flex min-h-0 min-w-0 flex-1 flex-col rounded-[var(--radius-xl)] bg-[var(--color-surface)] p-4">
                    <AnimatePresence mode="wait" initial={false}>
                      {mode === "tts" ? (
                        <StudioFade
                          key="generate"
                          id="generate"
                          className="flex min-h-0 flex-1 flex-col"
                        >
                          <textarea
                            value={text}
                            onChange={(e) => {
                              if (busy) return;
                              setText(e.target.value);
                            }}
                            readOnly={busy}
                            disabled={busy}
                            spellCheck={false}
                            aria-busy={busy}
                            dir={ttsSpeech.dir}
                            lang={ttsSpeech.lang}
                            className={cn(
                              "min-h-0 flex-1 resize-none bg-transparent p-2 text-[15px] text-[var(--color-fg)] outline-none placeholder:text-[var(--color-faint)] select-text",
                              ttsSpeech.className,
                              busy && "cursor-not-allowed opacity-60",
                            )}
                            style={{
                              userSelect: "text",
                              WebkitUserSelect: "text",
                              unicodeBidi: "plaintext",
                            }}
                            placeholder="Type or paste your script…"
                          />

                          {error ? (
                            <div className="mb-3 rounded-[12px] border border-[var(--color-danger)]/30 bg-[var(--color-danger)]/10 px-3 py-2 text-[12px] text-[var(--color-danger)] select-text">
                              {error}
                            </div>
                          ) : null}

                          <GenerateDock
                            chars={chars}
                            words={words}
                            estSec={est}
                            busy={busy}
                            genElapsedSec={genElapsedSec}
                            canGenerate={Boolean(
                              voiceId && text.trim() && !switchingTo && !busy,
                            )}
                            sampleScripts={SAMPLE_SCRIPTS}
                            matchedSample={matchedSample}
                            sampleOpen={sampleOpen}
                            onSampleOpenChange={(open) => {
                              if (busy && open) return;
                              setSampleOpen(open);
                            }}
                            onApplySample={applySample}
                            onGenerate={() => void generate()}
                            onCancel={cancelGenerate}
                            meta={meta}
                          />
                        </StudioFade>
                      ) : mode === "player" ? (
                        <StudioFade
                          key="player"
                          id="player"
                          className="flex min-h-0 flex-1 flex-col"
                        >
                          <PlayerScreen
                            take={playerTake}
                            hasTakes={takes.length > 0}
                            canPrev={canPrev}
                            canNext={canNext}
                            player={playerRef.current}
                            playback={playerUi}
                            repeatMode={repeatMode}
                            autoplayNext={autoplayNext}
                            onTogglePlay={() => void togglePlay()}
                            onSeek={(t) => playerRef.current.seek(t)}
                            onPrev={() => void skipPlayerTake(-1)}
                            onNext={() => void skipPlayerTake(1)}
                            onCycleRepeat={cycleRepeat}
                            onToggleAutoplay={toggleAutoplay}
                            onVolume={(v) => playerRef.current.setVolume(v)}
                            onToggleMute={() => playerRef.current.toggleMute()}
                            onSave={() => {
                              if (!playerTake) return;
                              void downloadTakeById(playerTake.id);
                            }}
                            onGoGenerate={() => setMode("tts")}
                            onTranscribe={
                              playerTake &&
                              !playerTake.id.startsWith("session-")
                                ? () => {
                                    setSttPendingTake({
                                      cacheHash: playerTake.id,
                                      label:
                                        playerTake.name ||
                                        playerTake.voiceName ||
                                        "Take",
                                    });
                                    setMode("stt");
                                  }
                                : undefined
                            }
                          />
                        </StudioFade>
                      ) : mode === "voices" ? (
                        <StudioFade
                          key="voices"
                          id="voices"
                          className="flex min-h-0 flex-1 flex-col"
                        >
                          <VoicesManagerScreen
                            client={client}
                            voices={voices}
                            engines={engines}
                            activeEngine={activeEngine}
                            switchingTo={switchingTo}
                            onRefresh={async () => {
                              await softRefresh();
                            }}
                            onUseVoice={async (id, switchToEngine) => {
                              if (busyRef.current) {
                                pushToast({
                                  title: "Generation in progress",
                                  body: "Wait for the current run to finish before changing voice.",
                                  tone: "info",
                                });
                                return;
                              }
                              // Switch first so the voice filter includes this id before we select it.
                              if (
                                switchToEngine &&
                                switchToEngine !== activeEngine
                              ) {
                                await switchEngine(switchToEngine);
                              }
                              setVoiceId(id);
                              setMode("tts");
                              pushToast({
                                title: "Voice selected",
                                body: switchToEngine
                                  ? "Switched engine and selected voice."
                                  : "Ready to generate.",
                                tone: "success",
                              });
                            }}
                            onToast={(t) => pushToast(t)}
                          />
                        </StudioFade>
                      ) : null}
                    </AnimatePresence>
                  </section>

                  {/* —— Right: voice library (Generate) or takes (Recents) —— */}
                  <AnimatePresence initial={false}>
                    {mode !== "voices" ? (
                      <motion.div
                        key="tts-rail"
                        initial={
                          reduceMotion
                            ? false
                            : { width: 0, opacity: 0, x: 28, marginLeft: 0 }
                        }
                        animate={{
                          width: TTS_RAIL_WIDTH,
                          opacity: 1,
                          x: 0,
                          marginLeft: 12,
                        }}
                        exit={
                          reduceMotion
                            ? { width: 0, opacity: 0, marginLeft: 0 }
                            : { width: 0, opacity: 0, x: 28, marginLeft: 0 }
                        }
                        transition={
                          reduceMotion
                            ? { duration: 0.01 }
                            : studioRailTransition
                        }
                        className="flex min-h-0 shrink-0 flex-col overflow-hidden"
                      >
                        <div className="flex h-full min-h-0 w-[300px] flex-col gap-3">
                          <aside className="flex min-h-0 flex-1 flex-col rounded-[var(--radius-xl)] bg-[var(--color-surface)] p-4">
                            {mode === "player" ? (
                              <RecentTakesPanel
                                takes={takes}
                                selectedId={playerTakeId}
                                playingId={
                                  playerUi.playing ? loadedTakeId : null
                                }
                                onPlayTake={(id) => void playTakeFromList(id)}
                                onDownload={(id) => void downloadTakeById(id)}
                                onDelete={requestDeleteTake}
                                onGoGenerate={() => setMode("tts")}
                              />
                            ) : (
                              <>
                                <div className="mb-3 flex items-center justify-between gap-2">
                                  <div className="text-[13px] font-medium text-[var(--color-fg)]">
                                    Voice library
                                  </div>
                                  <button
                                    type="button"
                                    disabled={busy}
                                    onClick={() => setMode("voices")}
                                    className="inline-flex items-center gap-1 rounded-full px-2 py-1 text-[11px] font-medium text-[var(--color-muted)] transition-colors hover:bg-[var(--color-inset)] hover:text-[var(--color-fg)] disabled:opacity-40"
                                    title="Manage custom voices"
                                  >
                                    <MagicWand size={12} />
                                    Manage
                                  </button>
                                </div>

                                <StudioStagger
                                  className={cn(
                                    "min-h-0 flex-1 space-y-1 overflow-auto pr-0.5",
                                    busy && "pointer-events-none opacity-50",
                                  )}
                                >
                                  {displayedVoices.length === 0 ? (
                                    <p className="px-1 text-[12px] text-[var(--color-faint)]">
                                      No voices for this engine. Open Engines to
                                      install or download.
                                    </p>
                                  ) : (
                                    displayedVoices.map((v) => {
                                      const on = v.id === voiceId;
                                      const canPreview = voiceHasSampleAudio(v);
                                      const previewing =
                                        voicePreviewId === v.id;
                                      const previewBusy =
                                        voicePreviewBusy === v.id;
                                      return (
                                        <StudioStaggerItem
                                          key={v.id}
                                          className={cn(
                                            "flex w-full items-center gap-2 rounded-[14px] px-2 py-2 transition-colors",
                                            on
                                              ? "bg-[var(--color-surface-2)]"
                                              : "hover:bg-[var(--color-surface-2)]/60",
                                          )}
                                        >
                                          <button
                                            type="button"
                                            disabled={busy}
                                            onClick={() => {
                                              if (busy) return;
                                              setError(null);
                                              setVoiceId(v.id);
                                            }}
                                            className="flex min-w-0 flex-1 items-center gap-3 text-left disabled:cursor-not-allowed disabled:opacity-50"
                                          >
                                            <VoiceAvatar
                                              voice={v}
                                              apiBase={client.api}
                                              size={44}
                                            />
                                            <span className="min-w-0 flex-1">
                                              <span className="block truncate text-[13px] font-medium text-[var(--color-fg)]">
                                                {v.name}
                                              </span>
                                              <span className="block truncate text-[11px] text-[var(--color-faint)]">
                                                {[v.gender, v.language]
                                                  .filter(Boolean)
                                                  .join(" · ") || "Voice"}
                                              </span>
                                            </span>
                                          </button>
                                          {canPreview ? (
                                            <button
                                              type="button"
                                              title={
                                                previewing
                                                  ? "Pause preview"
                                                  : "Preview sample"
                                              }
                                              disabled={previewBusy || busy}
                                              onClick={(e) => {
                                                e.stopPropagation();
                                                if (busy) return;
                                                void toggleVoicePreview(v);
                                              }}
                                              className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-full text-[var(--color-muted)] transition-colors hover:bg-[var(--color-inset)] hover:text-[var(--color-fg)] disabled:opacity-40"
                                            >
                                              {previewBusy ? (
                                                <CircleNotch
                                                  size={14}
                                                  className="animate-spin"
                                                />
                                              ) : previewing ? (
                                                <Pause
                                                  size={14}
                                                  weight="fill"
                                                />
                                              ) : (
                                                <Play size={14} weight="fill" />
                                              )}
                                            </button>
                                          ) : null}
                                        </StudioStaggerItem>
                                      );
                                    })
                                  )}
                                </StudioStagger>

                                <div
                                  className={cn(
                                    "mt-3 max-h-[42%] space-y-3 overflow-y-auto border-t border-[var(--color-border)] px-2.5 py-3",
                                    busy && "pointer-events-none opacity-50",
                                  )}
                                  aria-disabled={busy}
                                >
                                  {/* Language — Kokoro filters voices; Chatterbox/Qwen set synth language_id */}
                                  {filterByLang &&
                                  filterLanguages.length > 0 ? (
                                    <label className="block">
                                      <span className="mb-1.5 block text-[11px] text-[var(--color-faint)]">
                                        Language
                                      </span>
                                      <Select
                                        value={langFilter}
                                        disabled={busy}
                                        shape="pill"
                                        size="md"
                                        onChange={setLangFilter}
                                        options={[
                                          {
                                            value: "all",
                                            label: "All languages",
                                          },
                                          ...filterLanguages.map((l) => ({
                                            value: l.code,
                                            label: l.label || l.code,
                                          })),
                                        ]}
                                      />
                                    </label>
                                  ) : null}

                                  {synthLang &&
                                  (activeInfo?.languages.length ?? 0) > 0 ? (
                                    <label className="block">
                                      <span className="mb-1.5 block text-[11px] text-[var(--color-faint)]">
                                        Speech language
                                      </span>
                                      <Select
                                        value={synthLanguage}
                                        disabled={busy}
                                        shape="pill"
                                        size="md"
                                        onChange={setSynthLanguage}
                                        options={[
                                          {
                                            value: "",
                                            label:
                                              activeEngine === "omnivoice"
                                                ? "Auto (600+ languages)"
                                                : "Auto",
                                          },
                                          ...(activeInfo?.languages.map(
                                            (l) => ({
                                              value: l.code,
                                              label:
                                                l.label || l.name || l.code,
                                            }),
                                          ) ?? []),
                                        ]}
                                      />
                                    </label>
                                  ) : null}

                                  {showCfg ? (
                                    <div>
                                      <div className="mb-1.5 flex items-center justify-between text-[11px]">
                                        <span className="text-[var(--color-faint)]">
                                          {cfgHints.label}
                                        </span>
                                        <span className="font-mono text-[var(--color-muted)]">
                                          {cfg.toFixed(cfgHints.precision)}
                                        </span>
                                      </div>
                                      <input
                                        type="range"
                                        className="slider"
                                        min={cfgHints.min}
                                        max={cfgHints.max}
                                        step={cfgHints.step}
                                        value={cfg}
                                        disabled={busy}
                                        onChange={(e) =>
                                          setCfg(Number(e.target.value))
                                        }
                                      />
                                      {cfgHints.hint ? (
                                        <p className="mt-1 text-[10px] leading-snug text-[var(--color-faint)]">
                                          {cfgHints.hint}
                                        </p>
                                      ) : null}
                                    </div>
                                  ) : null}

                                  {isChatterbox ? (
                                    <div>
                                      <div className="mb-1.5 flex items-center justify-between text-[11px]">
                                        <span className="text-[var(--color-faint)]">
                                          Exaggeration
                                        </span>
                                        <span className="font-mono text-[var(--color-muted)]">
                                          {exaggeration.toFixed(2)}
                                        </span>
                                      </div>
                                      <input
                                        type="range"
                                        className="slider"
                                        min={0}
                                        max={2}
                                        step={0.05}
                                        value={exaggeration}
                                        disabled={busy}
                                        onChange={(e) =>
                                          setExaggeration(
                                            Number(e.target.value),
                                          )
                                        }
                                      />
                                      <p className="mt-1 text-[10px] leading-snug text-[var(--color-faint)]">
                                        Voice expressiveness — higher is more
                                        dramatic.
                                      </p>
                                    </div>
                                  ) : null}

                                  {isKokoro ? (
                                    <div>
                                      <div className="mb-1.5 flex items-center justify-between text-[11px]">
                                        <span className="text-[var(--color-faint)]">
                                          Speed
                                        </span>
                                        <span className="font-mono text-[var(--color-muted)]">
                                          {kokoroSpeed.toFixed(2)}×
                                        </span>
                                      </div>
                                      <input
                                        type="range"
                                        className="slider"
                                        min={0.5}
                                        max={2}
                                        step={0.05}
                                        value={kokoroSpeed}
                                        disabled={busy}
                                        onChange={(e) =>
                                          setKokoroSpeed(Number(e.target.value))
                                        }
                                      />
                                    </div>
                                  ) : null}

                                  {isVoxcpm ? (
                                    <div>
                                      <div className="mb-1.5 text-[11px] text-[var(--color-faint)]">
                                        Quality
                                      </div>
                                      <div className="flex gap-1">
                                        {(
                                          ["fast", "balanced", "high"] as const
                                        ).map((q) => (
                                          <button
                                            key={q}
                                            type="button"
                                            disabled={busy}
                                            onClick={() => {
                                              if (busy) return;
                                              setQuality(q);
                                              try {
                                                localStorage.setItem(
                                                  "vs.voxcpm.quality",
                                                  q,
                                                );
                                              } catch {
                                                /* ignore */
                                              }
                                            }}
                                            className={cn(
                                              "flex-1 rounded-full border px-2 py-1.5 text-[11px] font-medium capitalize transition-colors disabled:pointer-events-none disabled:opacity-40",
                                              quality === q
                                                ? "border-[var(--color-accent)]/50 bg-[var(--color-accent-soft)] text-[var(--color-accent)]"
                                                : "border-[var(--color-border)] text-[var(--color-muted)] hover:text-[var(--color-fg)]",
                                            )}
                                          >
                                            {q}
                                          </button>
                                        ))}
                                      </div>
                                      <p className="mt-1 text-[10px] leading-snug text-[var(--color-faint)]">
                                        Steps: Fast 5 · Balanced 10 · High 25
                                      </p>
                                    </div>
                                  ) : null}

                                  {isQwen ? (
                                    <div className="space-y-2.5">
                                      <div className="text-[11px] font-medium text-[var(--color-muted)]">
                                        Advanced generation
                                      </div>
                                      {(
                                        [
                                          {
                                            key: "temperature" as const,
                                            label: "Temperature",
                                            min: 0.1,
                                            max: 2,
                                            step: 0.05,
                                          },
                                          {
                                            key: "topP" as const,
                                            label: "Top P",
                                            min: 0,
                                            max: 1,
                                            step: 0.05,
                                          },
                                          {
                                            key: "topK" as const,
                                            label: "Top K",
                                            min: 0,
                                            max: 100,
                                            step: 1,
                                          },
                                          {
                                            key: "repetitionPenalty" as const,
                                            label: "Repetition",
                                            min: 1,
                                            max: 2,
                                            step: 0.05,
                                          },
                                        ] as const
                                      ).map((row) => (
                                        <div key={row.key}>
                                          <div className="mb-1 flex items-center justify-between text-[11px]">
                                            <span className="text-[var(--color-faint)]">
                                              {row.label}
                                            </span>
                                            <span className="font-mono text-[var(--color-muted)]">
                                              {qwenParams[row.key].toFixed(
                                                row.key === "topK" ? 0 : 2,
                                              )}
                                            </span>
                                          </div>
                                          <input
                                            type="range"
                                            className="slider"
                                            min={row.min}
                                            max={row.max}
                                            step={row.step}
                                            value={qwenParams[row.key]}
                                            disabled={busy}
                                            onChange={(e) =>
                                              setQwenParams((p) => ({
                                                ...p,
                                                [row.key]: Number(
                                                  e.target.value,
                                                ),
                                              }))
                                            }
                                          />
                                        </div>
                                      ))}
                                    </div>
                                  ) : null}

                                  {!showCfg &&
                                  !isChatterbox &&
                                  !isKokoro &&
                                  !isVoxcpm &&
                                  !isQwen &&
                                  !filterByLang &&
                                  !synthLang ? (
                                    <p className="text-[11px] leading-relaxed text-[var(--color-faint)]">
                                      This engine has no extra knobs — pick a
                                      voice and generate.
                                    </p>
                                  ) : null}
                                </div>
                              </>
                            )}
                          </aside>

                          {/* {mode === "tts" ? (
          <SessionTakesBox
            takes={sessionTakes}
            playingId={playerUi.playing ? loadedTakeId : null}
            onPlayTake={(id) => void playTakeFromList(id)}
          />
        ) : null} */}
                        </div>
                      </motion.div>
                    ) : null}
                  </AnimatePresence>
                </div>
              </StudioFade>
            )}
          </AnimatePresence>
        </div>
      </div>

      <GlobalTransportHost open={globalBarOpen && Boolean(nowPlayingTake)}>
        {nowPlayingTake ? (
          <AudioTransportBar
            compact
            playing={playerUi.playing}
            currentTime={playerUi.currentTime}
            duration={
              playerUi.duration > 0
                ? playerUi.duration
                : nowPlayingTake.durationSec
            }
            volume={playerUi.volume}
            muted={playerUi.muted}
            canPrev={canPrev}
            canNext={canNext}
            repeatMode={repeatMode}
            autoplayNext={autoplayNext}
            onTogglePlay={() => void togglePlay()}
            onSeek={(t) => playerRef.current.seek(t)}
            onPrev={() => void skipPlayerTake(-1)}
            onNext={() => void skipPlayerTake(1)}
            onCycleRepeat={cycleRepeat}
            onToggleAutoplay={toggleAutoplay}
            onVolume={(v) => playerRef.current.setVolume(v)}
            onToggleMute={() => playerRef.current.toggleMute()}
            onSave={() => void downloadTakeById(nowPlayingTake.id)}
            onClose={() => {
              playerRef.current.pause();
              setGlobalBarOpen(false);
            }}
          />
        ) : null}
      </GlobalTransportHost>

      <ToastHost toasts={toasts} onDismiss={dismissToast} />

      <ConfirmDialog
        open={Boolean(deleteTarget)}
        title="Delete this generation?"
        body={
          deleteTarget
            ? `“${deleteTarget.name}” will be removed from the studio cache. You can generate it again later.`
            : ""
        }
        confirmLabel="Delete"
        danger
        busy={deleteBusy}
        onCancel={() => {
          if (!deleteBusy) setDeleteTarget(null);
        }}
        onConfirm={() => void confirmDeleteTake()}
      />

      <EngineManager
        open={managerOpen}
        engines={engines}
        activeName={activeEngine}
        switchingTo={switchingTo}
        jobsApi={jobsApi}
        sheet={jobSheet}
        onOpenSheet={setJobSheet}
        onCloseSheet={() => setJobSheet(null)}
        onClose={() => setManagerOpen(false)}
        onSwitch={switchEngine}
        onOpenDownloads={openDownloads}
      />

      <AsrManager
        open={asrManagerOpen}
        engines={asrEngines}
        activeName={asrActive}
        switchingTo={asrSwitchingTo}
        busy={sttBusy}
        jobsApi={jobsApi}
        onOpenSheet={setJobSheet}
        onOpenDownloads={openDownloads}
        onClose={() => setAsrManagerOpen(false)}
        onSwitch={switchAsr}
      />

      <DownloadsManager
        open={downloadsOpen}
        jobsApi={jobsApi}
        onClose={() => setDownloadsOpen(false)}
        onOpenModels={openModelsForEngine}
      />
    </div>
  );
}
