/** First-run onboarding completion + draft selections. */

const COMPLETE_KEY = "vs.onboarding.complete";
/** Set to `"1"` / `"true"` to always show onboarding (dev / QA). */
export const FORCE_KEY = "vs.onboarding.force";
const DRAFT_KEY = "vs.onboarding.draft";

export interface OnboardingDraft {
  ttsEngines: string[];
  sttEngines: string[];
}

export const DEFAULT_ONBOARDING_DRAFT: OnboardingDraft = {
  ttsEngines: ["kokoro"],
  sttEngines: ["whisper-turbo"],
};

function truthyStorage(value: string | null): boolean {
  if (!value) return false;
  const v = value.trim().toLowerCase();
  return v === "1" || v === "true" || v === "yes" || v === "on";
}

function uniqNonEmpty(list: unknown): string[] {
  if (!Array.isArray(list)) return [];
  const out: string[] = [];
  for (const item of list) {
    if (typeof item !== "string") continue;
    const name = item.trim();
    if (!name || out.includes(name)) continue;
    out.push(name);
  }
  return out;
}

/** Dev override: `localStorage.setItem("vs.onboarding.force", "1")` */
export function isOnboardingForced(): boolean {
  try {
    return truthyStorage(localStorage.getItem(FORCE_KEY));
  } catch {
    return false;
  }
}

export function setOnboardingForced(forced: boolean): void {
  try {
    if (forced) localStorage.setItem(FORCE_KEY, "1");
    else localStorage.removeItem(FORCE_KEY);
  } catch {
    /* ignore */
  }
}

export function isOnboardingComplete(): boolean {
  if (isOnboardingForced()) return false;
  try {
    return localStorage.getItem(COMPLETE_KEY) === "1";
  } catch {
    return false;
  }
}

export function markOnboardingComplete(): void {
  // Force mode keeps replaying onboarding — don't persist "complete".
  if (isOnboardingForced()) return;
  try {
    localStorage.setItem(COMPLETE_KEY, "1");
    localStorage.removeItem(DRAFT_KEY);
  } catch {
    /* ignore */
  }
}

export function readOnboardingDraft(): OnboardingDraft {
  try {
    const raw = localStorage.getItem(DRAFT_KEY);
    if (!raw) return { ...DEFAULT_ONBOARDING_DRAFT, ttsEngines: [...DEFAULT_ONBOARDING_DRAFT.ttsEngines], sttEngines: [...DEFAULT_ONBOARDING_DRAFT.sttEngines] };
    const parsed = JSON.parse(raw) as Partial<OnboardingDraft> & {
      ttsEngine?: string;
      sttEngine?: string;
    };
    const ttsEngines = uniqNonEmpty(parsed.ttsEngines);
    const sttEngines = uniqNonEmpty(parsed.sttEngines);
    // Migrate legacy single-select draft keys.
    if (!ttsEngines.length && typeof parsed.ttsEngine === "string" && parsed.ttsEngine.trim()) {
      ttsEngines.push(parsed.ttsEngine.trim());
    }
    if (!sttEngines.length && typeof parsed.sttEngine === "string" && parsed.sttEngine.trim()) {
      sttEngines.push(parsed.sttEngine.trim());
    }
    return {
      ttsEngines: ttsEngines.length
        ? ttsEngines
        : [...DEFAULT_ONBOARDING_DRAFT.ttsEngines],
      sttEngines: sttEngines.length
        ? sttEngines
        : [...DEFAULT_ONBOARDING_DRAFT.sttEngines],
    };
  } catch {
    return {
      ttsEngines: [...DEFAULT_ONBOARDING_DRAFT.ttsEngines],
      sttEngines: [...DEFAULT_ONBOARDING_DRAFT.sttEngines],
    };
  }
}

export function writeOnboardingDraft(draft: OnboardingDraft): void {
  try {
    localStorage.setItem(
      DRAFT_KEY,
      JSON.stringify({
        ttsEngines: uniqNonEmpty(draft.ttsEngines),
        sttEngines: uniqNonEmpty(draft.sttEngines),
      }),
    );
  } catch {
    /* ignore */
  }
}

/**
 * Show onboarding when forced, unfinished, or a required model is missing.
 * Force via: localStorage.setItem("vs.onboarding.force", "1")
 */
export function shouldShowOnboarding(opts: {
  hasTtsModel: boolean;
  hasSttModel: boolean;
}): boolean {
  if (isOnboardingForced()) return true;
  if (isOnboardingComplete()) return false;
  return !(opts.hasTtsModel && opts.hasSttModel);
}

/** Prefer a recommended engine when selected, else the first selection. */
export function pickPrimaryEngine(
  selected: string[],
  preferred: string,
): string | null {
  if (!selected.length) return null;
  if (selected.includes(preferred)) return preferred;
  return selected[0] ?? null;
}
