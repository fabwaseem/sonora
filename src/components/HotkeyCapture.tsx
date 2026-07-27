import { useCallback, useEffect, useRef, useState } from "react";
import { Keyboard, RadioButton } from "@phosphor-icons/react";
import { cn } from "@/lib/utils";

/** Map KeyboardEvent.code → Tauri global-shortcut token. */
function codeToTauriKey(code: string): string | null {
  if (code.startsWith("Key") && code.length === 4) return code; // KeyA
  if (code.startsWith("Digit")) return code; // Digit0
  if (/^F([1-9]|1[0-9]|2[0-4])$/.test(code)) return code;
  const map: Record<string, string> = {
    Space: "Space",
    Tab: "Tab",
    Escape: "Escape",
    Backspace: "Backspace",
    Delete: "Delete",
    Insert: "Insert",
    Home: "Home",
    End: "End",
    PageUp: "PageUp",
    PageDown: "PageDown",
    ArrowUp: "ArrowUp",
    ArrowDown: "ArrowDown",
    ArrowLeft: "ArrowLeft",
    ArrowRight: "ArrowRight",
    Minus: "Minus",
    Equal: "Equal",
    BracketLeft: "BracketLeft",
    BracketRight: "BracketRight",
    Backslash: "Backslash",
    Semicolon: "Semicolon",
    Quote: "Quote",
    Backquote: "Backquote",
    Comma: "Comma",
    Period: "Period",
    Slash: "Slash",
    Numpad0: "NumPad0",
    Numpad1: "NumPad1",
    Numpad2: "NumPad2",
    Numpad3: "NumPad3",
    Numpad4: "NumPad4",
    Numpad5: "NumPad5",
    Numpad6: "NumPad6",
    Numpad7: "NumPad7",
    Numpad8: "NumPad8",
    Numpad9: "NumPad9",
    NumpadAdd: "NumPadAdd",
    NumpadSubtract: "NumPadSubtract",
    NumpadMultiply: "NumPadMultiply",
    NumpadDivide: "NumPadDivide",
    NumpadDecimal: "NumPadDecimal",
    NumpadEnter: "Enter",
  };
  return map[code] ?? null;
}

const MODIFIER_CODES = new Set([
  "ControlLeft",
  "ControlRight",
  "MetaLeft",
  "MetaRight",
  "AltLeft",
  "AltRight",
  "ShiftLeft",
  "ShiftRight",
  "OSLeft",
  "OSRight",
]);

export function eventToShortcut(e: KeyboardEvent): string | null {
  if (MODIFIER_CODES.has(e.code)) return null;
  const key = codeToTauriKey(e.code);
  if (!key) return null;

  const parts: string[] = [];
  // Prefer CommandOrControl so one string works cross-platform; on Windows it's Ctrl.
  if (e.ctrlKey || e.metaKey) parts.push("CommandOrControl");
  if (e.altKey) parts.push("Alt");
  if (e.shiftKey) parts.push("Shift");
  parts.push(key);
  return parts.join("+");
}

/** Human-readable chips for a Tauri shortcut string. */
export function shortcutToLabels(shortcut: string): string[] {
  if (!shortcut.trim()) return [];
  return shortcut.split("+").map((part) => {
    switch (part) {
      case "CommandOrControl":
      case "Control":
        return "Ctrl";
      case "Super":
      case "Meta":
        return "Win";
      case "Alt":
        return "Alt";
      case "Shift":
        return "Shift";
      case "Space":
        return "Space";
      case "ArrowUp":
        return "↑";
      case "ArrowDown":
        return "↓";
      case "ArrowLeft":
        return "←";
      case "ArrowRight":
        return "→";
      default:
        if (part.startsWith("Key") && part.length === 4) return part.slice(3);
        if (part.startsWith("Digit")) return part.slice(5);
        if (part.startsWith("NumPad")) return `Num ${part.slice(6)}`;
        return part;
    }
  });
}

function isValidShortcut(s: string): boolean {
  const parts = s.split("+").filter(Boolean);
  if (parts.length === 0) return false;
  const key = parts[parts.length - 1]!;
  if (
    key === "CommandOrControl" ||
    key === "Control" ||
    key === "Alt" ||
    key === "Shift" ||
    key === "Super" ||
    key === "…"
  ) {
    return false;
  }
  const lower = s.toLowerCase();
  if (
    lower === "alt+f4" ||
    lower === "commandorcontrol+w" ||
    lower === "commandorcontrol+q" ||
    lower === "escape"
  ) {
    return false;
  }
  return true;
}

function Keycap({
  label,
  capturing,
  pending,
}: {
  label: string;
  capturing?: boolean;
  pending?: boolean;
}) {
  return (
    <span
      className={cn(
        "inline-flex h-8 min-w-8 items-center justify-center rounded-[8px] border px-2.5 font-mono text-[12px] font-semibold tracking-wide shadow-[inset_0_-1px_0_rgba(0,0,0,0.35)]",
        pending
          ? "border-dashed border-[var(--color-accent)]/45 bg-[var(--color-accent-soft)]/50 text-[var(--color-muted)]"
          : capturing
            ? "border-[var(--color-accent)]/45 bg-[var(--color-surface)] text-[var(--color-fg)]"
            : "border-[var(--color-border)] bg-[var(--color-inset)] text-[var(--color-fg)]",
      )}
    >
      {label}
    </span>
  );
}

interface HotkeyCaptureProps {
  value: string;
  onChange: (shortcut: string) => void;
  /** Pause global hotkey while capturing (avoid firing dictation). */
  onCapturingChange?: (capturing: boolean) => void;
  disabled?: boolean;
  className?: string;
}

export function HotkeyCapture({
  value,
  onChange,
  onCapturingChange,
  disabled = false,
  className,
}: HotkeyCaptureProps) {
  const [capturing, setCapturing] = useState(false);
  const [draft, setDraft] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [justSet, setJustSet] = useState(false);
  const draftRef = useRef<string | null>(null);
  const capturingRef = useRef(false);
  const boxRef = useRef<HTMLDivElement>(null);
  const justSetTimer = useRef<number | null>(null);

  const display = draft ?? value;
  const labels = shortcutToLabels(display);
  const pendingEllipsis = Boolean(draft?.endsWith("+…"));

  const setDraftSafe = useCallback((next: string | null) => {
    draftRef.current = next;
    setDraft(next);
  }, []);

  const cancelCapture = useCallback(() => {
    if (!capturingRef.current) return;
    capturingRef.current = false;
    setCapturing(false);
    setDraftSafe(null);
    setError(null);
    onCapturingChange?.(false);
  }, [onCapturingChange, setDraftSafe]);

  const commitShortcut = useCallback(
    (shortcut: string) => {
      if (!isValidShortcut(shortcut)) {
        setError("Choose a key with optional Ctrl / Alt / Shift.");
        return;
      }
      onChange(shortcut);
      capturingRef.current = false;
      setCapturing(false);
      setDraftSafe(null);
      setError(null);
      onCapturingChange?.(false);
      setJustSet(true);
      if (justSetTimer.current) window.clearTimeout(justSetTimer.current);
      justSetTimer.current = window.setTimeout(() => setJustSet(false), 1200);
    },
    [onChange, onCapturingChange, setDraftSafe],
  );

  const startCapture = useCallback(() => {
    if (disabled || capturingRef.current) return;
    capturingRef.current = true;
    setCapturing(true);
    setDraftSafe(null);
    setError(null);
    setJustSet(false);
    onCapturingChange?.(true);
    requestAnimationFrame(() => boxRef.current?.focus());
  }, [disabled, onCapturingChange, setDraftSafe]);

  useEffect(() => {
    if (!capturing) return;

    const onKeyDown = (e: KeyboardEvent) => {
      if (e.repeat) return;
      e.preventDefault();
      e.stopPropagation();

      if (e.code === "Escape") {
        cancelCapture();
        return;
      }

      if (MODIFIER_CODES.has(e.code)) {
        const parts: string[] = [];
        if (e.ctrlKey || e.metaKey) parts.push("CommandOrControl");
        if (e.altKey) parts.push("Alt");
        if (e.shiftKey) parts.push("Shift");
        setDraftSafe(parts.length ? `${parts.join("+")}+…` : null);
        setError(null);
        return;
      }

      const next = eventToShortcut(e);
      if (!next) {
        setError("That key can’t be used as a shortcut.");
        return;
      }
      if (!isValidShortcut(next)) {
        setError("Pick a different combination (avoid Alt+F4, Ctrl+W…).");
        setDraftSafe(next);
        return;
      }
      setDraftSafe(next);
      setError(null);
    };

    const onKeyUp = (e: KeyboardEvent) => {
      e.preventDefault();
      e.stopPropagation();

      const current = draftRef.current;

      // Auto-commit when the main key is released.
      if (
        current &&
        !current.endsWith("+…") &&
        !MODIFIER_CODES.has(e.code) &&
        isValidShortcut(current)
      ) {
        commitShortcut(current);
        return;
      }

      if (current?.endsWith("+…")) {
        if (!e.ctrlKey && !e.metaKey && !e.altKey && !e.shiftKey) {
          setDraftSafe(null);
        }
      }
    };

    const onBlurWindow = () => cancelCapture();
    const onVisibility = () => {
      if (document.hidden) cancelCapture();
    };

    window.addEventListener("keydown", onKeyDown, true);
    window.addEventListener("keyup", onKeyUp, true);
    window.addEventListener("blur", onBlurWindow);
    document.addEventListener("visibilitychange", onVisibility);
    return () => {
      window.removeEventListener("keydown", onKeyDown, true);
      window.removeEventListener("keyup", onKeyUp, true);
      window.removeEventListener("blur", onBlurWindow);
      document.removeEventListener("visibilitychange", onVisibility);
    };
  }, [capturing, cancelCapture, commitShortcut, setDraftSafe]);

  useEffect(() => {
    if (disabled && capturing) cancelCapture();
  }, [disabled, capturing, cancelCapture]);

  useEffect(() => {
    return () => {
      if (justSetTimer.current) window.clearTimeout(justSetTimer.current);
    };
  }, []);

  const hint = error
    ? error
    : capturing
      ? pendingEllipsis
        ? "Keep holding, then press a key…"
        : labels.length
          ? "Release to set · Esc to cancel"
          : "Press your shortcut · Esc to cancel"
      : justSet
        ? "Shortcut updated"
        : "Click anywhere to rebind · works system-wide";

  return (
    <div
      ref={boxRef}
      role="button"
      tabIndex={disabled ? -1 : 0}
      aria-label="Global hotkey"
      aria-pressed={capturing}
      onClick={() => {
        if (!capturing) startCapture();
      }}
      onKeyDown={(e) => {
        if (capturing || disabled) return;
        if (e.key === "Enter" || e.key === " ") {
          e.preventDefault();
          startCapture();
        }
      }}
      className={cn(
        "group relative overflow-hidden rounded-[14px] border outline-none transition-[border-color,background-color,box-shadow] duration-200",
        capturing
          ? "cursor-default border-[var(--color-accent)]/55 bg-[color-mix(in_srgb,var(--color-accent)_8%,var(--color-inset))] shadow-[0_0_0_1px_color-mix(in_srgb,var(--color-accent)_28%,transparent)]"
          : justSet
            ? "cursor-pointer border-[var(--color-success)]/45 bg-[color-mix(in_srgb,var(--color-success)_8%,var(--color-inset))]"
            : "cursor-pointer border-[var(--color-border)] bg-[var(--color-inset)] hover:border-[color-mix(in_srgb,var(--color-fg)_18%,var(--color-border))] hover:bg-[var(--color-surface-2)]/35 focus-visible:border-[var(--color-accent)]/50 focus-visible:shadow-[0_0_0_3px_color-mix(in_srgb,var(--color-accent)_28%,transparent)]",
        disabled && "pointer-events-none opacity-50",
        className,
      )}
    >
      {capturing ? (
        <span
          aria-hidden
          className="pointer-events-none absolute inset-x-0 top-0 h-px bg-[linear-gradient(90deg,transparent,var(--color-accent),transparent)] opacity-80"
        />
      ) : null}

      <div className="flex items-start gap-3 px-3.5 py-3.5">
        <div className="min-w-0 flex-1">
          <div className="mb-2.5 flex items-center gap-2">
            <span className="text-[11px] font-medium tracking-wide text-[var(--color-muted)] uppercase">
              Global hotkey
            </span>
            {capturing ? (
              <span className="inline-flex items-center gap-1 rounded-full bg-[var(--color-accent-soft)] px-1.5 py-0.5 text-[10px] font-medium text-[var(--color-accent-2)]">
                <RadioButton
                  size={10}
                  weight="fill"
                  className="animate-pulse text-[var(--color-accent)]"
                />
                Listening
              </span>
            ) : justSet ? (
              <span className="text-[10px] font-medium text-[var(--color-success)]">
                Updated
              </span>
            ) : null}
          </div>

          <div className="flex min-h-9 flex-wrap items-center gap-1.5">
            {capturing && !labels.length ? (
              <span className="text-[13px] text-[var(--color-muted)]">
                Waiting for keys…
              </span>
            ) : labels.length ? (
              labels.map((label, i) => (
                <span key={`${label}-${i}`} className="inline-flex items-center gap-1.5">
                  {i > 0 ? (
                    <span
                      aria-hidden
                      className="text-[11px] font-medium text-[var(--color-faint)]"
                    >
                      +
                    </span>
                  ) : null}
                  <Keycap
                    label={label === "…" ? "…" : label}
                    capturing={capturing}
                    pending={label === "…"}
                  />
                </span>
              ))
            ) : (
              <span className="text-[13px] text-[var(--color-faint)]">
                No shortcut set
              </span>
            )}
          </div>

          <p
            className={cn(
              "mt-2.5 text-[11px] leading-relaxed",
              error
                ? "text-[var(--color-danger)]"
                : justSet
                  ? "text-[var(--color-success)]"
                  : "text-[var(--color-faint)]",
            )}
          >
            {hint}
          </p>
        </div>

        <div
          className={cn(
            "mt-0.5 flex size-9 shrink-0 items-center justify-center rounded-[10px] border transition-colors",
            capturing
              ? "border-[var(--color-accent)]/35 bg-[var(--color-accent-soft)] text-[var(--color-accent-2)]"
              : "border-[var(--color-border)] bg-[var(--color-surface)] text-[var(--color-muted)] group-hover:text-[var(--color-fg)]",
          )}
          aria-hidden
        >
          <Keyboard size={16} weight={capturing ? "fill" : "regular"} />
        </div>
      </div>
    </div>
  );
}
