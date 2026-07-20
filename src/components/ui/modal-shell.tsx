import {
  useEffect,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { cn } from "@/lib/utils";

export const MODAL_MS = 200;

/** Keep content mounted through the exit animation. */
export function useModalPresence(open: boolean, durationMs = MODAL_MS) {
  const [mounted, setMounted] = useState(open);
  const [entered, setEntered] = useState(false);

  useEffect(() => {
    if (open) {
      setMounted(true);
      return;
    }
    setEntered(false);
    const t = window.setTimeout(() => setMounted(false), durationMs);
    return () => window.clearTimeout(t);
  }, [open, durationMs]);

  useEffect(() => {
    if (!mounted || !open) {
      if (!open) setEntered(false);
      return;
    }
    const id = requestAnimationFrame(() => {
      requestAnimationFrame(() => setEntered(true));
    });
    return () => cancelAnimationFrame(id);
  }, [mounted, open]);

  return { mounted, entered };
}

interface ModalShellProps {
  open: boolean;
  onClose?: () => void;
  children: ReactNode;
  /** Tailwind z-index class. Default z-50. */
  zClass?: string;
  align?: "center" | "end";
  labelledBy?: string;
  /** When true, outside clicks do nothing. */
  backdropDisabled?: boolean;
  className?: string;
}

/**
 * Shared modal chrome: faded backdrop + scale/fade panel.
 * Clicking outside the panel closes (unless backdropDisabled).
 */
export function ModalShell({
  open,
  onClose,
  children,
  zClass = "z-50",
  align: _align = "center",
  labelledBy,
  backdropDisabled = false,
  className,
}: ModalShellProps) {
  const { mounted, entered } = useModalPresence(open);
  const panelRef = useRef<HTMLDivElement>(null);

  if (!mounted) return null;

  return (
    <div
      className={cn(
        "fixed inset-0 flex items-center justify-center p-4",
        zClass,
        className,
      )}
      role="dialog"
      aria-modal="true"
      aria-labelledby={labelledBy}
      data-state={entered ? "open" : "closed"}
      onMouseDown={(e) => {
        if (backdropDisabled || !onClose) return;
        // Hit-test the real panel (first child), not the full-width wrapper,
        // so empty space around a max-width card still counts as outside.
        const panel = panelRef.current;
        if (panel && panel.contains(e.target as Node)) return;
        onClose();
      }}
    >
      <div
        aria-hidden
        className={cn(
          "pointer-events-none absolute inset-0 bg-black/65 backdrop-blur-[2px] transition-opacity duration-200 ease-out",
          entered ? "opacity-100" : "opacity-0",
        )}
      />
      <div
        ref={panelRef}
        className={cn(
          "relative transition-[opacity,transform] duration-200 ease-[cubic-bezier(0.16,1,0.3,1)]",
          entered
            ? "translate-y-0 scale-100 opacity-100"
            : "translate-y-2 scale-[0.97] opacity-0",
        )}
        onMouseDown={(e) => e.stopPropagation()}
      >
        {children}
      </div>
    </div>
  );
}
