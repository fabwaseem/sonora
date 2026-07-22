import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  ArrowLeft,
  ArrowRight,
  Check,
  CheckCircle,
  CircleNotch,
  DownloadSimple,
  HardDrives,
  Lightning,
  Microphone,
  Sparkle,
  Waveform,
  WarningCircle,
  type Icon,
} from "@phosphor-icons/react";
import { AnimatePresence, motion, useReducedMotion } from "motion/react";
import { Button } from "@/components/ui/button";
import { HotkeyCapture, shortcutToLabels } from "@/components/HotkeyCapture";
import { Select } from "@/components/ui/select";
import { useEngineJobs } from "@/hooks/useEngineJobs";
import {
  ASR_TIER_LABEL,
  DOWNLOADABLE,
  INSTALLABLE,
  MODEL_SIZE_LABEL,
  createBackend,
  engineDownloadJobKind,
  type AsrEngineInfo,
  type EngineInfo,
} from "@/lib/backend";
import { dictation } from "@/lib/dictation";
import {
  type DictationPrefs,
  readDictationPrefs,
} from "@/lib/dictationPrefs";
import { engineLanguageCoverageLabel } from "@/lib/engineHints";
import {
  fadeUpItem,
  footerVariants,
  onboardSpring,
  onboardTransition,
  scaleInItem,
  stageCopyVariants,
  staggerContainer,
  stepPanelVariants,
} from "@/lib/onboardingMotion";
import {
  DEFAULT_ONBOARDING_DRAFT,
  markOnboardingComplete,
  pickPrimaryEngine,
  readOnboardingDraft,
  writeOnboardingDraft,
} from "@/lib/onboardingPrefs";
import { useSpeechFieldUi } from "@/lib/speechTypography";
import { cn } from "@/lib/utils";

type Step = "welcome" | "tts" | "stt" | "download" | "dictation";

const STEPS: Step[] = ["welcome", "tts", "stt", "download", "dictation"];

const STEP_META: Record<
  Step,
  { label: string; title: string; subtitle: string; kicker: string }
> = {
  welcome: {
    label: "Welcome",
    kicker: "Private studio",
    title: "Speech that never leaves your machine",
    subtitle:
      "Generate voices, transcribe audio, and dictate anywhere — fully local, fully yours.",
  },
  tts: {
    label: "Voice",
    kicker: "Step 01",
    title: "Pick voice engines",
    subtitle: "Start light — you can always add more later from the studio.",
  },
  stt: {
    label: "Speech",
    kicker: "Step 02",
    title: "Pick transcription models",
    subtitle:
      "Powers speech-to-text and dictation. Smaller is faster; larger is sharper.",
  },
  download: {
    label: "Download",
    kicker: "Step 03",
    title: "Pulling models onto this PC",
    subtitle: "Stay for the downloads, or continue in the background.",
  },
  dictation: {
    label: "Dictation",
    kicker: "Step 04",
    title: "Wire up your hotkey",
    subtitle:
      "Set the shortcut and language, then try speaking into the field on the right.",
  },
};

interface OnboardingFlowProps {
  backendUrl: string;
  onComplete: () => void;
}

function AmbientWave({ active = true }: { active?: boolean }) {
  return (
    <div
      className={cn("onboard-wave-hero", !active && "opacity-40")}
      aria-hidden
    >
      {Array.from({ length: 28 }, (_, i) => (
        <span
          key={i}
          style={{
            animationDelay: `${i * 0.045}s`,
            height: `${18 + Math.abs(Math.sin(i * 0.55)) * 42}%`,
          }}
        />
      ))}
    </div>
  );
}

function StageNav({ step }: { step: Step }) {
  const idx = STEPS.indexOf(step);
  const reduce = useReducedMotion() ?? false;
  return (
    <ol className="onboard-stage-nav" aria-label="Onboarding progress">
      {STEPS.map((s, i) => {
        const done = i < idx;
        const active = i === idx;
        return (
          <motion.li
            key={s}
            className={cn(
              "onboard-stage-nav-item",
              active && "is-active",
              done && "is-done",
            )}
            initial={reduce ? false : { opacity: 0, x: -8 }}
            animate={{ opacity: 1, x: 0 }}
            transition={{ ...onboardTransition, delay: reduce ? 0 : i * 0.04 }}
          >
            <motion.span
              className="onboard-stage-nav-index"
              layout
              transition={onboardSpring}
            >
              <AnimatePresence mode="wait" initial={false}>
                <motion.span
                  key={done ? "done" : active ? "active" : "idle"}
                  initial={reduce ? false : { opacity: 0, scale: 0.7 }}
                  animate={{ opacity: 1, scale: 1 }}
                  exit={reduce ? undefined : { opacity: 0, scale: 0.7 }}
                  transition={{ duration: 0.2 }}
                  className="inline-flex"
                >
                  {done ? (
                    <Check size={11} weight="bold" />
                  ) : (
                    String(i + 1).padStart(2, "0")
                  )}
                </motion.span>
              </AnimatePresence>
            </motion.span>
            <span className="onboard-stage-nav-label">{STEP_META[s].label}</span>
          </motion.li>
        );
      })}
    </ol>
  );
}

const TTS_ICONS: Record<string, Icon> = {
  kokoro: Sparkle,
  vibevoice: Waveform,
  chatterbox: Microphone,
  omnivoice: Lightning,
  xtts: Microphone,
  voxcpm: HardDrives,
  qwen: Waveform,
};

function toggleSelection(list: string[], name: string): string[] {
  if (list.includes(name)) return list.filter((n) => n !== name);
  return [...list, name];
}

function ModelPickCard({
  selected,
  recommended,
  ready,
  title,
  description,
  size,
  detail,
  icon: IconCmp,
  onSelect,
}: {
  selected: boolean;
  recommended?: boolean;
  ready?: boolean;
  title: string;
  description: string;
  size?: string;
  detail?: string;
  icon: Icon;
  index?: number;
  onSelect: () => void;
}) {
  const reduce = useReducedMotion() ?? false;
  return (
    <motion.button
      type="button"
      onClick={onSelect}
      aria-pressed={selected}
      variants={scaleInItem(reduce)}
      whileTap={reduce ? undefined : { scale: 0.995 }}
      transition={{ duration: 0.15 }}
      className={cn(
        "onboard-model group relative w-full max-w-full rounded-[16px] border text-left outline-none transition-colors duration-150",
        "focus-visible:border-[var(--color-accent)] focus-visible:ring-1 focus-visible:ring-[var(--color-accent)]/40",
        selected
          ? "border-[var(--color-accent)]/55 bg-[var(--color-accent-soft)]/35"
          : "border-[var(--color-border)] bg-[var(--color-surface)]/70 hover:border-[var(--color-border-strong)]",
        recommended &&
          !selected &&
          "border-[var(--color-accent)]/25 bg-[var(--color-accent-soft)]/10",
      )}
    >
      <div className="flex min-w-0 items-start gap-3 px-3.5 py-3.5">
        <div
          className={cn(
            "flex h-11 w-11 shrink-0 items-center justify-center rounded-[12px] transition-colors duration-150",
            selected
              ? "bg-[var(--color-accent)] text-white"
              : recommended
                ? "bg-[var(--color-accent-soft)] text-[var(--color-accent)]"
                : "bg-[var(--color-inset)] text-[var(--color-muted)]",
          )}
        >
          <IconCmp
            size={20}
            weight={selected || recommended ? "fill" : "duotone"}
          />
        </div>

        <div className="min-w-0 flex-1 overflow-hidden">
          <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
            <span className="truncate text-[14px] font-semibold tracking-[-0.015em] text-[var(--color-fg)]">
              {title}
            </span>
            {recommended ? (
              <span className="inline-flex shrink-0 items-center gap-1 rounded-full bg-[var(--color-accent)] px-2 py-0.5 text-[10px] font-semibold uppercase tracking-[0.08em] text-white">
                <Sparkle size={10} weight="fill" />
                Recommended
              </span>
            ) : null}
            {ready ? (
              <span className="inline-flex shrink-0 items-center gap-1 text-[11px] font-medium text-[var(--color-success)]">
                <Check size={12} weight="bold" />
                Ready
              </span>
            ) : null}
          </div>

          <p className="mt-1 line-clamp-2 break-words text-[12px] leading-relaxed text-[var(--color-muted)]">
            {description}
          </p>

          {(size || detail) && (
            <div className="mt-2 flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1 text-[11px]">
              {size ? (
                <span
                  className={cn(
                    "inline-flex max-w-full items-center gap-1.5 rounded-[8px] px-2 py-1 font-mono tabular-nums",
                    selected
                      ? "bg-[var(--color-accent)]/15 text-[var(--color-accent-2)]"
                      : "bg-[var(--color-inset)] text-[var(--color-muted)]",
                  )}
                >
                  <HardDrives size={12} weight="bold" className="shrink-0" />
                  <span className="truncate">{size}</span>
                </span>
              ) : null}
              {detail ? (
                <span className="truncate text-[var(--color-faint)]">{detail}</span>
              ) : null}
            </div>
          )}
        </div>

        <span
          className={cn(
            "mt-0.5 flex h-5 w-5 shrink-0 items-center justify-center rounded-[6px] border transition-colors duration-150",
            selected
              ? "border-[var(--color-accent)] bg-[var(--color-accent)] text-white"
              : "border-[var(--color-border-strong)] text-transparent",
          )}
          aria-hidden
        >
          <Check size={11} weight="bold" />
        </span>
      </div>
    </motion.button>
  );
}

function DownloadRow({
  label,
  kind,
  job,
  ready,
}: {
  label: string;
  kind: string;
  job: { phase: string; percent: number | null; message: string; error: string | null; meta: string | null } | null;
  ready: boolean;
}) {
  const reduce = useReducedMotion() ?? false;
  const running = job?.phase === "running" || job?.phase === "queued";
  const errored = job?.phase === "error";
  const done = ready || job?.phase === "done";
  const pct = done ? 100 : Math.max(0, Math.min(100, job?.percent ?? (running ? 4 : 0)));

  return (
    <motion.div
      variants={fadeUpItem(reduce)}
      className="rounded-[16px] border border-[var(--color-border)] bg-[var(--color-surface)]/80 p-4"
    >
      <div className="flex items-start gap-3">
        <motion.div
          className={cn(
            "flex h-10 w-10 shrink-0 items-center justify-center rounded-[12px]",
            done
              ? "bg-[var(--color-success)]/15 text-[var(--color-success)]"
              : errored
                ? "bg-[var(--color-danger)]/15 text-[var(--color-danger)]"
                : "bg-[var(--color-accent-soft)] text-[var(--color-accent)]",
          )}
          animate={done && !reduce ? { scale: [1, 1.08, 1] } : undefined}
          transition={{ duration: 0.4 }}
        >
          {done ? (
            <CheckCircle size={20} weight="fill" />
          ) : errored ? (
            <WarningCircle size={20} weight="fill" />
          ) : running ? (
            <CircleNotch size={20} className="animate-spin" />
          ) : (
            <DownloadSimple size={20} />
          )}
        </motion.div>
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-2">
            <span className="text-[14px] font-medium text-[var(--color-fg)]">
              {label}
            </span>
            <span className="rounded-full bg-[var(--color-surface-2)] px-2 py-0.5 text-[10px] text-[var(--color-muted)]">
              {kind}
            </span>
          </div>
          <p
            className={cn(
              "mt-1 text-[12px]",
              errored ? "text-[var(--color-danger)]" : "text-[var(--color-muted)]",
            )}
          >
            {errored
              ? job?.error ?? "Download failed"
              : done
                ? "Ready on this device"
                : job?.message || "Waiting to start…"}
          </p>
          <div className="mt-3 h-1.5 overflow-hidden rounded-full bg-[var(--color-surface-2)] ring-1 ring-[var(--color-border)]">
            <motion.div
              className={cn(
                "h-full rounded-full",
                errored
                  ? "bg-[var(--color-danger)]"
                  : "bg-[linear-gradient(90deg,var(--color-accent),var(--color-accent-2))]",
              )}
              initial={false}
              animate={{ width: `${pct}%` }}
              transition={{ duration: 0.45, ease: [0.16, 1, 0.3, 1] }}
            />
          </div>
          {job?.meta && running ? (
            <p className="mt-1.5 font-mono text-[11px] tabular-nums text-[var(--color-faint)]">
              {job.meta}
            </p>
          ) : null}
        </div>
        <motion.span
          className="shrink-0 font-mono text-[12px] tabular-nums text-[var(--color-accent)]"
          key={Math.round(pct)}
          initial={reduce ? false : { opacity: 0.5, y: 2 }}
          animate={{ opacity: 1, y: 0 }}
          transition={{ duration: 0.2 }}
        >
          {Math.round(pct)}%
        </motion.span>
      </div>
    </motion.div>
  );
}

export function OnboardingFlow({ backendUrl, onComplete }: OnboardingFlowProps) {
  const client = useMemo(() => createBackend(backendUrl), [backendUrl]);
  const draft = useMemo(() => readOnboardingDraft(), []);
  const reduceMotion = useReducedMotion() ?? false;

  const [step, setStep] = useState<Step>("welcome");
  const [direction, setDirection] = useState(1);
  const [ttsEngines, setTtsEngines] = useState<EngineInfo[]>([]);
  const [sttEngines, setSttEngines] = useState<AsrEngineInfo[]>([]);
  const [selectedTts, setSelectedTts] = useState<string[]>(
    () => draft.ttsEngines.length ? draft.ttsEngines : [...DEFAULT_ONBOARDING_DRAFT.ttsEngines],
  );
  const [selectedStt, setSelectedStt] = useState<string[]>(
    () => draft.sttEngines.length ? draft.sttEngines : [...DEFAULT_ONBOARDING_DRAFT.sttEngines],
  );
  const [loadingCatalog, setLoadingCatalog] = useState(true);
  const [catalogError, setCatalogError] = useState<string | null>(null);
  const [downloadsStarted, setDownloadsStarted] = useState(false);
  const [activating, setActivating] = useState(false);
  const [activateError, setActivateError] = useState<string | null>(null);
  const [prefs, setPrefs] = useState<DictationPrefs>(() => readDictationPrefs());
  const [status, setStatus] = useState(() => dictation.getStatus());
  const [testText, setTestText] = useState("");
  const dictationSpeech = useSpeechFieldUi({
    language: prefs.language,
    text: testText,
  });
  const startedKeysRef = useRef<Set<string>>(new Set());
  const advancedAfterDownloadRef = useRef(false);

  const goToStep = useCallback(
    (next: Step) => {
      const from = STEPS.indexOf(step);
      const to = STEPS.indexOf(next);
      setDirection(to >= from ? 1 : -1);
      setStep(next);
    },
    [step],
  );

  const refreshCatalog = useCallback(async () => {
    const [tts, asr] = await Promise.all([
      client.listEngines(),
      client.listAsrEngines(),
    ]);
    setTtsEngines(tts.engines);
    setSttEngines(asr.engines);
    return { tts, asr };
  }, [client]);

  useEffect(() => {
    let cancelled = false;
    void (async () => {
      setLoadingCatalog(true);
      setCatalogError(null);
      try {
        const { tts, asr } = await refreshCatalog();
        if (cancelled) return;
        const ttsNames = new Set(tts.engines.map((e) => e.name));
        const sttNames = new Set(asr.engines.map((e) => e.name));
        setSelectedTts((cur) => {
          const kept = cur.filter((n) => ttsNames.has(n));
          if (kept.length) return kept;
          const fallback =
            tts.engines.find((e) => e.name === "kokoro")?.name ??
            tts.engines[0]?.name ??
            "kokoro";
          return [fallback];
        });
        setSelectedStt((cur) => {
          const kept = cur.filter((n) => sttNames.has(n));
          if (kept.length) return kept;
          const fallback =
            asr.engines.find((e) => e.name === "whisper-turbo")?.name ??
            asr.engines[0]?.name ??
            "whisper-turbo";
          return [fallback];
        });
      } catch (e) {
        if (!cancelled) {
          setCatalogError(e instanceof Error ? e.message : String(e));
        }
      } finally {
        if (!cancelled) setLoadingCatalog(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [refreshCatalog]);

  useEffect(() => {
    writeOnboardingDraft({ ttsEngines: selectedTts, sttEngines: selectedStt });
  }, [selectedTts, selectedStt]);

  useEffect(() => {
    return dictation.subscribe(setStatus);
  }, []);

  const jobsApiRef = useRef<ReturnType<typeof useEngineJobs> | null>(null);
  const jobsApi = useEngineJobs(client, (job) => {
    if (job.kind === "install" && DOWNLOADABLE.has(job.engineName)) {
      void (async () => {
        const api = jobsApiRef.current;
        try {
          api?.dismissJob(`install:${job.engineName}`);
          const eng = await client.listEngines();
          const info = eng.engines.find((e) => e.name === job.engineName);
          if (info && !info.downloaded) {
            await api?.startJob("download", job.engineName, job.displayName);
          }
          await refreshCatalog();
        } catch {
          /* surfaced via job error */
        }
      })();
      return;
    }
    void refreshCatalog();
  });
  jobsApiRef.current = jobsApi;

  const primaryTts = pickPrimaryEngine(selectedTts, "kokoro");
  const primaryStt = pickPrimaryEngine(selectedStt, "whisper-turbo");
  const sttInfo =
    sttEngines.find((e) => e.name === primaryStt) ??
    sttEngines.find((e) => selectedStt.includes(e.name)) ??
    null;

  const selectedTtsInfos = useMemo(
    () =>
      selectedTts
        .map((name) => ttsEngines.find((e) => e.name === name))
        .filter((e): e is EngineInfo => Boolean(e)),
    [selectedTts, ttsEngines],
  );
  const selectedSttInfos = useMemo(
    () =>
      selectedStt
        .map((name) => sttEngines.find((e) => e.name === name))
        .filter((e): e is AsrEngineInfo => Boolean(e)),
    [selectedStt, sttEngines],
  );

  const isEngineReady = (engine: { downloaded: boolean; partial?: boolean }) =>
    Boolean(engine.downloaded && !engine.partial);

  const allSelectedReady =
    selectedTtsInfos.length > 0 &&
    selectedSttInfos.length > 0 &&
    selectedTtsInfos.every(isEngineReady) &&
    selectedSttInfos.every(isEngineReady);

  const anyFailed = [...selectedTts, ...selectedStt].some(
    (name) => jobsApi.jobForEngine(name)?.phase === "error",
  );

  const downloadTotal = selectedTts.length + selectedStt.length;
  const downloadReadyCount =
    selectedTtsInfos.filter(isEngineReady).length +
    selectedSttInfos.filter(isEngineReady).length;

  const startDownloads = useCallback(async () => {
    setDownloadsStarted(true);
    setActivateError(null);
    advancedAfterDownloadRef.current = false;

    const queue: { kind: "install" | "download"; name: string; display: string }[] = [];

    for (const info of selectedTtsInfos) {
      if (isEngineReady(info)) continue;
      const kind = engineDownloadJobKind(info) ?? "download";
      const key = `${kind}:${info.name}`;
      if (startedKeysRef.current.has(key)) continue;
      startedKeysRef.current.add(key);
      queue.push({
        kind,
        name: info.name,
        display: info.display_name,
      });
    }

    for (const info of selectedSttInfos) {
      if (isEngineReady(info)) continue;
      const key = `download:${info.name}`;
      if (startedKeysRef.current.has(key)) continue;
      startedKeysRef.current.add(key);
      queue.push({
        kind: "download",
        name: info.name,
        display: info.display_name,
      });
    }

    for (const item of queue) {
      try {
        await jobsApi.startJob(item.kind, item.name, item.display);
      } catch (e) {
        setActivateError(e instanceof Error ? e.message : String(e));
      }
    }
  }, [jobsApi, selectedSttInfos, selectedTtsInfos]);

  useEffect(() => {
    if (step !== "download" || downloadsStarted) return;
    if (loadingCatalog) return;
    void startDownloads();
  }, [downloadsStarted, loadingCatalog, startDownloads, step]);

  const activateSelections = useCallback(async () => {
    setActivating(true);
    setActivateError(null);
    try {
      if (primaryTts) {
        await client.activateEngine(primaryTts);
      }
      if (primaryStt) {
        await client.activateAsr(primaryStt);
      }
      // Point dictation at the primary STT model by default.
      const next = {
        ...dictation.getPrefs(),
        model: primaryStt ?? dictation.getPrefs().model,
        enabled: true,
      };
      dictation.updatePrefs(next);
      setPrefs(next);
      await refreshCatalog();
    } catch (e) {
      setActivateError(e instanceof Error ? e.message : String(e));
      throw e;
    } finally {
      setActivating(false);
    }
  }, [client, primaryStt, primaryTts, refreshCatalog]);

  useEffect(() => {
    if (step !== "download" || !allSelectedReady || advancedAfterDownloadRef.current)
      return;
    if (anyFailed) return;
    advancedAfterDownloadRef.current = true;
    void (async () => {
      try {
        await activateSelections();
        goToStep("dictation");
      } catch {
        /* stay on download with error */
      }
    })();
  }, [activateSelections, allSelectedReady, anyFailed, goToStep, step]);

  const finish = useCallback(
    (opts?: { background?: boolean }) => {
      markOnboardingComplete();
      if (!opts?.background) {
        // Best-effort activate if user finished dictation before auto-activate.
        void activateSelections().catch(() => undefined);
      }
      onComplete();
    },
    [activateSelections, onComplete],
  );

  const goBackground = useCallback(() => {
    markOnboardingComplete();
    onComplete();
  }, [onComplete]);

  const patchPrefs = (partial: Partial<DictationPrefs>) => {
    const next = { ...prefs, ...partial };
    setPrefs(next);
    dictation.updatePrefs(next);
  };

  const meta = STEP_META[step];
  const canContinueFromTts = selectedTts.length > 0;
  const canContinueFromStt = selectedStt.length > 0;

  const langOptions = useMemo(() => {
    const langs = sttInfo?.languages ?? [];
    return [
      { value: "", label: "Auto-detect (all languages)" },
      ...(langs.length
        ? langs.map((l) => ({
            value: l.code,
            label: l.label || l.name || l.code,
          }))
        : [
            { value: "en", label: "English" },
            { value: "ur", label: "Urdu" },
            { value: "hi", label: "Hindi" },
          ]),
    ];
  }, [sttInfo]);

  const hotkeyLabels = shortcutToLabels(prefs.hotkey);

  const retryFailed = async () => {
    startedKeysRef.current.clear();
    advancedAfterDownloadRef.current = false;
    setActivateError(null);
    for (const name of [...selectedTts, ...selectedStt]) {
      const job = jobsApi.jobForEngine(name);
      if (job?.phase === "error") jobsApi.dismissJob(job.id);
    }
    await refreshCatalog();
    setDownloadsStarted(false);
  };

  const ctaMotion = reduceMotion
    ? {}
    : {
        whileHover: { scale: 1.015 },
        whileTap: { scale: 0.985 },
        transition: onboardSpring,
      };

  const backMotion = reduceMotion
    ? {}
    : {
        whileHover: { x: -2 },
        whileTap: { scale: 0.94 },
        transition: onboardSpring,
      };

  const footer = (
    <>
      {step === "welcome" ? (
        <motion.button
          type="button"
          className="onboard-cta group"
          onClick={() => goToStep("tts")}
          {...ctaMotion}
        >
          <span>Get started</span>
          <span className="onboard-cta-orb">
            <ArrowRight size={16} weight="bold" />
          </span>
        </motion.button>
      ) : null}

      {step === "tts" ? (
        <div className="onboard-actions">
          <motion.button
            type="button"
            className="onboard-back"
            title="Back"
            aria-label="Back"
            onClick={() => goToStep("welcome")}
            {...backMotion}
          >
            <ArrowLeft size={18} weight="bold" />
          </motion.button>
          <motion.button
            type="button"
            className="onboard-cta group min-w-0 flex-1"
            disabled={!canContinueFromTts || loadingCatalog}
            onClick={() => goToStep("stt")}
            {...ctaMotion}
          >
            <span>Continue</span>
            <span className="onboard-cta-orb">
              <ArrowRight size={16} weight="bold" />
            </span>
          </motion.button>
        </div>
      ) : null}

      {step === "stt" ? (
        <div className="onboard-actions">
          <motion.button
            type="button"
            className="onboard-back"
            title="Back"
            aria-label="Back"
            onClick={() => goToStep("tts")}
            {...backMotion}
          >
            <ArrowLeft size={18} weight="bold" />
          </motion.button>
          <motion.button
            type="button"
            className="onboard-cta group min-w-0 flex-1"
            disabled={!canContinueFromStt || loadingCatalog}
            onClick={() => {
              setDownloadsStarted(false);
              startedKeysRef.current.clear();
              advancedAfterDownloadRef.current = false;
              goToStep("download");
            }}
            {...ctaMotion}
          >
            <span>
              {downloadTotal > 1
                ? `Download ${downloadTotal} models`
                : "Download model"}
            </span>
            <span className="onboard-cta-orb">
              <DownloadSimple size={16} weight="bold" />
            </span>
          </motion.button>
        </div>
      ) : null}

      {step === "download" ? (
        <div className="flex flex-col gap-2">
          {allSelectedReady ? (
            <motion.button
              type="button"
              className="onboard-cta group"
              disabled={activating}
              onClick={() => {
                void activateSelections()
                  .then(() => goToStep("dictation"))
                  .catch(() => undefined);
              }}
              {...ctaMotion}
            >
              <span>Continue to dictation</span>
              <span className="onboard-cta-orb">
                <ArrowRight size={16} weight="bold" />
              </span>
            </motion.button>
          ) : (
            <motion.button
              type="button"
              className="onboard-cta group onboard-cta-secondary"
              onClick={goBackground}
              {...ctaMotion}
            >
              <span>Download in background</span>
              <span className="onboard-cta-orb">
                <ArrowRight size={16} weight="bold" />
              </span>
            </motion.button>
          )}
        </div>
      ) : null}

      {step === "dictation" ? (
        <div className="flex flex-col gap-2">
          <motion.button
            type="button"
            className="onboard-cta group"
            onClick={() => finish()}
            {...ctaMotion}
          >
            <span>Open studio</span>
            <span className="onboard-cta-orb">
              <Sparkle size={16} weight="fill" />
            </span>
          </motion.button>
          <Button
            size="lg"
            variant="ghost"
            className="w-full"
            onClick={() => finish()}
          >
            Skip for now
          </Button>
        </div>
      ) : null}
    </>
  );

  return (
    <div className="onboard-shell">
      <div className="onboard-atmosphere" aria-hidden>
        <div className="onboard-orb onboard-orb-a" />
        <div className="onboard-orb onboard-orb-b" />
        <div className="onboard-grid" />
        <div className="onboard-noise" />
      </div>

      <aside className="onboard-stage">
        <div className="onboard-stage-top">
          <motion.div
            className="flex items-center gap-3"
            initial={reduceMotion ? false : { opacity: 0, y: -8 }}
            animate={{ opacity: 1, y: 0 }}
            transition={onboardTransition}
          >
            <div className="boot-mark flex h-11 w-11 items-center justify-center rounded-[14px] bg-[var(--color-surface-2)] ring-1 ring-[var(--color-border)]">
              <img
                src="/logo.svg"
                alt=""
                width={44}
                height={44}
                className="h-11 w-11 rounded-[14px]"
                draggable={false}
              />
            </div>
            <div>
              <div className="text-[11px] font-semibold uppercase tracking-[0.2em] text-[var(--color-faint)]">
                Sonora
              </div>
              <div className="mt-0.5 text-[12px] text-[var(--color-muted)]">
                Local speech studio
              </div>
            </div>
          </motion.div>

          <StageNav step={step} />
        </div>

        <div className="onboard-stage-copy">
          <AnimatePresence mode="wait" custom={direction}>
            <motion.div
              key={step}
              custom={direction}
              variants={stageCopyVariants(reduceMotion)}
              initial="enter"
              animate="center"
              exit="exit"
              transition={onboardTransition}
            >
              <p className="onboard-kicker">{meta.kicker}</p>
              <h1 className="onboard-title">{meta.title}</h1>
              <p className="onboard-subtitle">{meta.subtitle}</p>
            </motion.div>
          </AnimatePresence>
        </div>

        <div className="onboard-stage-visual">
          <AmbientWave active={step === "welcome" || step === "download"} />
          <AnimatePresence mode="wait">
            <motion.div
              key={
                step === "welcome"
                  ? "cap-welcome"
                  : step === "download"
                    ? "cap-download"
                    : "cap-private"
              }
              className="onboard-stage-caption"
              initial={reduceMotion ? false : { opacity: 0, y: 6 }}
              animate={{ opacity: 1, y: 0 }}
              exit={reduceMotion ? undefined : { opacity: 0, y: -4 }}
              transition={{ duration: 0.3 }}
            >
              {step === "welcome"
                ? "Offline by design · GPU-ready · Windows"
                : step === "download"
                  ? "Models stay in your AppData folder"
                  : "Nothing leaves this computer"}
            </motion.div>
          </AnimatePresence>
        </div>
      </aside>

      <main className="onboard-panel">
        <div className="onboard-panel-inner">
          <div className="onboard-panel-scroll">
          <AnimatePresence mode="wait" custom={direction}>
          {step === "welcome" ? (
            <motion.div
              key="welcome"
              className="onboard-welcome"
              custom={direction}
              variants={stepPanelVariants(reduceMotion)}
              initial="enter"
              animate="center"
              exit="exit"
              transition={onboardTransition}
            >
              <motion.div
                className="onboard-welcome-hero"
                variants={staggerContainer(reduceMotion)}
                initial="hidden"
                animate="show"
              >
                <motion.span
                  className="onboard-welcome-badge"
                  variants={fadeUpItem(reduceMotion)}
                >
                  <Sparkle size={12} weight="fill" />
                  First-run setup
                </motion.span>
                <motion.p
                  className="onboard-welcome-lead"
                  variants={fadeUpItem(reduceMotion)}
                >
                  Three capabilities. One private runtime. About two minutes to
                  be productive.
                </motion.p>
              </motion.div>

              <motion.div
                className="onboard-feature-list"
                variants={staggerContainer(reduceMotion)}
                initial="hidden"
                animate="show"
              >
                {[
                  {
                    icon: Waveform,
                    title: "Natural speech",
                    detail:
                      "Generate studio-quality audio from text — fully offline.",
                    tag: "TTS",
                  },
                  {
                    icon: Microphone,
                    title: "Transcription",
                    detail:
                      "Turn meetings, clips, and recordings into editable text.",
                    tag: "STT",
                  },
                  {
                    icon: Lightning,
                    title: "Global dictation",
                    detail:
                      "Hold a hotkey and type with your voice in any Windows app.",
                    tag: "Hotkey",
                  },
                ].map((item, i) => {
                  const Icon = item.icon;
                  return (
                    <motion.div
                      key={item.title}
                      className="onboard-feature"
                      variants={fadeUpItem(reduceMotion)}
                      whileHover={reduceMotion ? undefined : { x: 3 }}
                    >
                      <span className="onboard-feature-icon">
                        <Icon size={20} weight="duotone" />
                      </span>
                      <span className="min-w-0 flex-1">
                        <span className="flex items-center gap-2">
                          <span className="text-[14px] font-semibold tracking-[-0.015em] text-[var(--color-fg)]">
                            {item.title}
                          </span>
                          <span className="rounded-full bg-[var(--color-inset)] px-2 py-0.5 font-mono text-[10px] text-[var(--color-faint)]">
                            {item.tag}
                          </span>
                        </span>
                        <span className="mt-1 block text-[12px] leading-relaxed text-[var(--color-muted)]">
                          {item.detail}
                        </span>
                      </span>
                      <span className="onboard-feature-num">
                        {String(i + 1).padStart(2, "0")}
                      </span>
                    </motion.div>
                  );
                })}
              </motion.div>
            </motion.div>
          ) : null}

          {step === "tts" ? (
            <motion.div
              key="tts"
              className="flex w-full min-w-0 flex-col gap-2"
              custom={direction}
              variants={stepPanelVariants(reduceMotion)}
              initial="enter"
              animate="center"
              exit="exit"
              transition={onboardTransition}
            >
              {loadingCatalog ? (
                <div className="flex items-center justify-center gap-2 py-16 text-[13px] text-[var(--color-muted)]">
                  <CircleNotch size={16} className="animate-spin" />
                  Loading engines…
                </div>
              ) : catalogError ? (
                <div className="rounded-[12px] border border-[var(--color-danger)]/30 bg-[var(--color-danger)]/10 px-3.5 py-3 text-[12px] text-[var(--color-danger)]">
                  {catalogError}
                </div>
              ) : (
                <motion.div
                  className="flex w-full min-w-0 flex-col gap-2"
                  variants={staggerContainer(reduceMotion)}
                  initial="hidden"
                  animate="show"
                >
                  {[...ttsEngines]
                    .sort((a, b) => {
                      if (a.name === "kokoro") return -1;
                      if (b.name === "kokoro") return 1;
                      return 0;
                    })
                    .map((engine, index) => {
                      const size = MODEL_SIZE_LABEL[engine.name];
                      const langs = engineLanguageCoverageLabel(engine);
                      const needsEnv =
                        INSTALLABLE.has(engine.name) && !engine.installed;
                      const detail = [
                        langs,
                        needsEnv ? "Needs one-time install" : null,
                      ]
                        .filter(Boolean)
                        .join(" · ");
                      return (
                        <ModelPickCard
                          key={engine.name}
                          index={index}
                          selected={selectedTts.includes(engine.name)}
                          recommended={engine.name === "kokoro"}
                          ready={engine.downloaded && !engine.partial}
                          title={engine.display_name}
                          description={engine.description}
                          size={size}
                          detail={detail || undefined}
                          icon={TTS_ICONS[engine.name] ?? Waveform}
                          onSelect={() =>
                            setSelectedTts((cur) =>
                              toggleSelection(cur, engine.name),
                            )
                          }
                        />
                      );
                    })}
                </motion.div>
              )}
            </motion.div>
          ) : null}

          {step === "stt" ? (
            <motion.div
              key="stt"
              className="flex w-full min-w-0 flex-col gap-2"
              custom={direction}
              variants={stepPanelVariants(reduceMotion)}
              initial="enter"
              animate="center"
              exit="exit"
              transition={onboardTransition}
            >
              {loadingCatalog ? (
                <div className="flex items-center justify-center gap-2 py-16 text-[13px] text-[var(--color-muted)]">
                  <CircleNotch size={16} className="animate-spin" />
                  Loading models…
                </div>
              ) : (
                <motion.div
                  className="flex w-full min-w-0 flex-col gap-2"
                  variants={staggerContainer(reduceMotion)}
                  initial="hidden"
                  animate="show"
                >
                  {[...sttEngines]
                    .sort((a, b) => {
                      if (a.name === "whisper-turbo") return -1;
                      if (b.name === "whisper-turbo") return 1;
                      // Keep Urdu fine-tunes after the general Whisper sizes.
                      const urdu = (n: string) =>
                        n.startsWith("whisper-urdu") ? 1 : 0;
                      return urdu(a.name) - urdu(b.name);
                    })
                    .map((engine, index) => {
                      const size =
                        engine.size || MODEL_SIZE_LABEL[engine.name] || "";
                      const tier = ASR_TIER_LABEL[engine.tier] ?? engine.tier;
                      return (
                        <ModelPickCard
                          key={engine.name}
                          index={index}
                          selected={selectedStt.includes(engine.name)}
                          recommended={engine.name === "whisper-turbo"}
                          ready={engine.downloaded && !engine.partial}
                          title={engine.display_name}
                          description={engine.description}
                          size={size}
                          detail={tier || undefined}
                          icon={Microphone}
                          onSelect={() =>
                            setSelectedStt((cur) =>
                              toggleSelection(cur, engine.name),
                            )
                          }
                        />
                      );
                    })}
                  <motion.p
                    variants={fadeUpItem(reduceMotion)}
                    className="px-1 pt-1 text-[11px] leading-relaxed text-[var(--color-faint)]"
                  >
                    Tiny / Small — faster · Turbo — recommended · Large — best
                    accuracy
                  </motion.p>
                </motion.div>
              )}
            </motion.div>
          ) : null}

          {step === "download" ? (
            <motion.div
              key="download"
              className="space-y-3"
              custom={direction}
              variants={stepPanelVariants(reduceMotion)}
              initial="enter"
              animate="center"
              exit="exit"
              transition={onboardTransition}
            >
              <div className="flex items-center justify-between gap-2 px-0.5 text-[11px] text-[var(--color-faint)]">
                <span>
                  {downloadReadyCount} of {downloadTotal} ready
                </span>
                <span>
                  {Math.round(
                    downloadTotal
                      ? (downloadReadyCount / downloadTotal) * 100
                      : 0,
                  )}
                  %
                </span>
              </div>

              <motion.div
                variants={staggerContainer(reduceMotion)}
                initial="hidden"
                animate="show"
                className="space-y-3"
              >
                {selectedTtsInfos.map((info) => (
                  <DownloadRow
                    key={`tts-${info.name}`}
                    label={info.display_name}
                    kind="Text to speech"
                    job={jobsApi.jobForEngine(info.name)}
                    ready={isEngineReady(info)}
                  />
                ))}
                {selectedSttInfos.map((info) => (
                  <DownloadRow
                    key={`stt-${info.name}`}
                    label={info.display_name}
                    kind="Speech to text"
                    job={jobsApi.jobForEngine(info.name)}
                    ready={isEngineReady(info)}
                  />
                ))}
              </motion.div>

              {activateError ? (
                <div className="rounded-[12px] border border-[var(--color-danger)]/30 bg-[var(--color-danger)]/10 px-3.5 py-3 text-[12px] text-[var(--color-danger)]">
                  {activateError}
                </div>
              ) : null}

              {allSelectedReady ? (
                <motion.div
                  className="flex items-center justify-center gap-2 py-2 text-[13px] text-[var(--color-success)]"
                  initial={reduceMotion ? false : { opacity: 0, scale: 0.96 }}
                  animate={{ opacity: 1, scale: 1 }}
                >
                  {activating ? (
                    <>
                      <CircleNotch size={16} className="animate-spin" />
                      Activating models…
                    </>
                  ) : (
                    <>
                      <Sparkle size={16} weight="fill" />
                      Models ready — continuing…
                    </>
                  )}
                </motion.div>
              ) : anyFailed ? (
                <div className="flex justify-center pt-1">
                  <Button variant="secondary" onClick={() => void retryFailed()}>
                    Retry failed downloads
                  </Button>
                </div>
              ) : null}
            </motion.div>
          ) : null}

          {step === "dictation" ? (
            <motion.div
              key="dictation"
              className="space-y-4"
              custom={direction}
              variants={stepPanelVariants(reduceMotion)}
              initial="enter"
              animate="center"
              exit="exit"
              transition={onboardTransition}
            >
              <motion.div
                className="rounded-[16px] border border-[var(--color-border)] bg-[var(--color-surface)]/80 p-4"
                variants={fadeUpItem(reduceMotion)}
                initial="hidden"
                animate="show"
              >
                <HotkeyCapture
                  value={prefs.hotkey}
                  onChange={(hotkey) => patchPrefs({ hotkey })}
                  onCapturingChange={(active) => {
                    void dictation.setHotkeyCaptureActive(active);
                  }}
                />

                <label className="mt-4 block">
                  <span className="mb-1.5 block text-[12px] text-[var(--color-muted)]">
                    Mode
                  </span>
                  <Select
                    value={prefs.mode}
                    shape="soft"
                    onChange={(v) =>
                      patchPrefs({ mode: v as DictationPrefs["mode"] })
                    }
                    options={[
                      { value: "toggle", label: "Toggle (press to start/stop)" },
                      { value: "ptt", label: "Push-to-talk (hold)" },
                    ]}
                  />
                </label>

                <label className="mt-4 block">
                  <span className="mb-1.5 block text-[12px] text-[var(--color-muted)]">
                    Language
                  </span>
                  <Select
                    value={prefs.language}
                    shape="soft"
                    onChange={(v) => patchPrefs({ language: v })}
                    options={langOptions}
                  />
                </label>
              </motion.div>

              <motion.div
                className="rounded-[16px] border border-[var(--color-border)] bg-[var(--color-surface)]/80 p-4"
                initial={reduceMotion ? false : { opacity: 0, y: 12 }}
                animate={{ opacity: 1, y: 0 }}
                transition={{ ...onboardTransition, delay: reduceMotion ? 0 : 0.08 }}
              >
                <div className="mb-2 flex items-center justify-between gap-2">
                  <span className="text-[13px] font-medium text-[var(--color-fg)]">
                    Try it here
                  </span>
                  <motion.span
                    layout
                    className={cn(
                      "rounded-full px-2 py-0.5 text-[10px] font-semibold uppercase tracking-[0.1em]",
                      status.phase === "listening"
                        ? "bg-[var(--color-accent-soft)] text-[var(--color-accent)]"
                        : status.phase === "success"
                          ? "bg-[var(--color-success)]/15 text-[var(--color-success)]"
                          : status.phase === "error"
                            ? "bg-[var(--color-danger)]/15 text-[var(--color-danger)]"
                            : "bg-[var(--color-surface-2)] text-[var(--color-muted)]",
                    )}
                  >
                    {status.phase === "listening"
                      ? "Listening"
                      : status.phase === "busy"
                        ? "Transcribing"
                        : status.phase === "success"
                          ? "Captured"
                          : status.phase === "error"
                            ? "Error"
                            : "Idle"}
                  </motion.span>
                </div>
                <p className="mb-3 text-[12px] leading-relaxed text-[var(--color-muted)]">
                  Click in the field, then press{" "}
                  {hotkeyLabels.length ? (
                    <span className="inline-flex flex-wrap gap-1 align-middle">
                      {hotkeyLabels.map((l, i) => (
                        <kbd
                          key={`${l}-${i}`}
                          className="rounded-[6px] border border-[var(--color-border)] bg-[var(--color-inset)] px-1.5 py-0.5 font-mono text-[11px] text-[var(--color-fg)]"
                        >
                          {l}
                        </kbd>
                      ))}
                    </span>
                  ) : (
                    "your hotkey"
                  )}{" "}
                  and speak. Text appears below.
                </p>
                <textarea
                  value={testText}
                  onChange={(e) => setTestText(e.target.value)}
                  placeholder="Focus here, press your hotkey, and say something…"
                  rows={4}
                  dir={dictationSpeech.dir}
                  lang={dictationSpeech.lang}
                  className={cn(
                    "w-full resize-none rounded-[12px] border border-[var(--color-border)] bg-[var(--color-inset)] px-3.5 py-3 text-[13px] text-[var(--color-fg)] outline-none placeholder:text-[var(--color-faint)] focus:border-[var(--color-accent)]/50 focus:ring-1 focus:ring-[var(--color-accent)]/30",
                    dictationSpeech.className,
                  )}
                  style={{ unicodeBidi: "plaintext" }}
                />
                {status.phase === "listening" || status.phase === "busy" ? (
                  <p className="mt-2 text-[12px] text-[var(--color-accent)]">
                    {status.partial
                      ? `Hearing: “${status.partial}”`
                      : status.phase === "busy"
                        ? "Transcribing…"
                        : "Listening… speak now"}
                  </p>
                ) : null}
                {status.phase === "success" && status.words ? (
                  <p className="mt-2 text-[12px] text-[var(--color-success)]">
                    Captured {status.words} word{status.words === 1 ? "" : "s"}.
                  </p>
                ) : null}
                {status.error ? (
                  <p className="mt-2 text-[12px] text-[var(--color-danger)]">
                    {status.error}
                  </p>
                ) : null}
                <p className="mt-2 text-[11px] text-[var(--color-faint)]">
                  Tip: dictation types into whatever window is focused — for this
                  test, keep Sonora focused on the field above.
                </p>
              </motion.div>
            </motion.div>
          ) : null}
          </AnimatePresence>
          </div>

          <div className="onboard-panel-footer">
            <AnimatePresence mode="wait" initial={false}>
              <motion.div
                key={step}
                variants={footerVariants(reduceMotion)}
                initial="hidden"
                animate="show"
                exit={
                  reduceMotion
                    ? { opacity: 0 }
                    : { opacity: 0, y: 6, transition: { duration: 0.18 } }
                }
              >
                {footer}
              </motion.div>
            </AnimatePresence>
          </div>
        </div>
      </main>
    </div>
  );
}
