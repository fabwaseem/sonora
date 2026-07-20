import { useCallback, useEffect, useRef, useState } from "react";
import { Keyboard, X } from "@phosphor-icons/react";
import { Button } from "@/components/ui/button";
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
  // Bare modifier-only is invalid
  if (
    key === "CommandOrControl" ||
    key === "Control" ||
    key === "Alt" ||
    key === "Shift" ||
    key === "Super"
  ) {
    return false;
  }
  // Discourage system-reserved chords
  const lower = s.toLowerCase();
  if (
    lower === "alt+f4" ||
    lower === "commandorcontrol+w" ||
    lower === "commandorcontrol+q"
  ) {
    return false;
  }
  return true;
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
  const boxRef = useRef<HTMLDivElement>(null);

  const display = draft ?? value;
  const labels = shortcutToLabels(display);

  const stopCapture = useCallback(
    (commit: boolean) => {
      if (commit && draft) {
        if (!isValidShortcut(draft)) {
          setError("Choose a key with optional Ctrl / Alt / Shift.");
          return;
        }
        onChange(draft);
      }
      setCapturing(false);
      setDraft(null);
      setError(null);
      onCapturingChange?.(false);
    },
    [draft, onChange, onCapturingChange],
  );

  const startCapture = () => {
    if (disabled) return;
    setCapturing(true);
    setDraft(null);
    setError(null);
    onCapturingChange?.(true);
    // Focus container so key events land here even if click left the button.
    requestAnimationFrame(() => boxRef.current?.focus());
  };

  useEffect(() => {
    if (!capturing) return;

    const onKeyDown = (e: KeyboardEvent) => {
      e.preventDefault();
      e.stopPropagation();

      if (e.code === "Escape") {
        stopCapture(false);
        return;
      }

      // Enter confirms current draft (or keeps existing if none yet)
      if (e.code === "Enter" || e.code === "NumpadEnter") {
        if (draft && isValidShortcut(draft)) {
          stopCapture(true);
        } else if (!draft) {
          setError("Press a key combination first.");
        } else {
          setError("That shortcut isn’t allowed.");
        }
        return;
      }

      if (MODIFIER_CODES.has(e.code)) {
        // Show live modifiers-only preview while holding
        const parts: string[] = [];
        if (e.ctrlKey || e.metaKey) parts.push("CommandOrControl");
        if (e.altKey) parts.push("Alt");
        if (e.shiftKey) parts.push("Shift");
        setDraft(parts.length ? parts.join("+") + "+…" : null);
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
        setDraft(next);
        return;
      }
      setDraft(next);
      setError(null);
    };

    const onKeyUp = (e: KeyboardEvent) => {
      // If user released everything and we only had modifiers+…, clear preview
      if (!draft?.endsWith("+…")) return;
      if (!e.ctrlKey && !e.metaKey && !e.altKey && !e.shiftKey) {
        setDraft(null);
      }
    };

    window.addEventListener("keydown", onKeyDown, true);
    window.addEventListener("keyup", onKeyUp, true);
    return () => {
      window.removeEventListener("keydown", onKeyDown, true);
      window.removeEventListener("keyup", onKeyUp, true);
    };
  }, [capturing, draft, stopCapture]);

  // If parent disables mid-capture, abort
  useEffect(() => {
    if (disabled && capturing) stopCapture(false);
  }, [disabled, capturing, stopCapture]);

  return (
    <div className={cn("block", className)}>
      <span className="mb-1.5 block text-[12px] text-[var(--color-muted)]">
        Hotkey
      </span>

      <div
        ref={boxRef}
        tabIndex={capturing ? 0 : -1}
        role="group"
        aria-label="Hotkey shortcut"
        className={cn(
          "rounded-[12px] border p-3 outline-none transition-colors",
          capturing
            ? "border-[var(--color-accent)]/60 bg-[var(--color-accent-soft)]/40 ring-1 ring-[var(--color-accent)]/35"
            : "border-[var(--color-border)] bg-[var(--color-surface)]",
          disabled && "opacity-50",
        )}
      >
        <div className="flex flex-wrap items-center gap-2">
          <div className="flex min-h-9 min-w-0 flex-1 flex-wrap items-center gap-1.5">
            {capturing && !labels.length ? (
              <span className="text-[13px] text-[var(--color-muted)]">
                Press a key combination…
              </span>
            ) : labels.length ? (
              labels.map((label, i) => (
                <span
                  key={`${label}-${i}`}
                  className={cn(
                    "inline-flex h-8 min-w-8 items-center justify-center rounded-[8px] border px-2.5 font-mono text-[12px] font-medium",
                    capturing
                      ? "border-[var(--color-accent)]/40 bg-[var(--color-surface)] text-[var(--color-fg)]"
                      : "border-[var(--color-border)] bg-[var(--color-inset)] text-[var(--color-fg)]",
                    label === "…" && "opacity-50",
                  )}
                >
                  {label}
                </span>
              ))
            ) : (
              <span className="text-[13px] text-[var(--color-faint)]">
                No shortcut set
              </span>
            )}
          </div>

          {capturing ? (
            <div className="flex shrink-0 gap-1.5">
              <Button
                type="button"
                variant="secondary"
                size="sm"
                onClick={() => stopCapture(false)}
              >
                Cancel
              </Button>
              <Button
                type="button"
                size="sm"
                disabled={!draft || draft.endsWith("+…") || !isValidShortcut(draft)}
                onClick={() => stopCapture(true)}
              >
                Set
              </Button>
            </div>
          ) : (
            <div className="flex shrink-0 gap-1.5">
              {value ? (
                <Button
                  type="button"
                  variant="ghost"
                  size="icon-sm"
                  icon={X}
                  disabled={disabled}
                  title="Clear"
                  onClick={() => onChange("")}
                />
              ) : null}
              <Button
                type="button"
                variant="secondary"
                size="sm"
                icon={Keyboard}
                disabled={disabled}
                onClick={startCapture}
              >
                {value ? "Change" : "Record"}
              </Button>
            </div>
          )}
        </div>

        <p
          className={cn(
            "mt-2 text-[11px] leading-relaxed",
            error ? "text-[var(--color-danger)]" : "text-[var(--color-faint)]",
          )}
        >
          {error
            ? error
            : capturing
              ? "Hold Ctrl / Alt / Shift, press a key, then Enter or Set. Esc cancels."
              : "Click Change, then press the keys you want. Works system-wide."}
        </p>
      </div>
    </div>
  );
}
