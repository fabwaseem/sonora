import { useRef, type ReactNode } from "react";
import { AnimatePresence, motion, useReducedMotion } from "motion/react";
import { STUDIO_EASE } from "@/lib/studioMotion";
import { cn } from "@/lib/utils";

/** Exit duration — keep in sync with panel transition. */
export const MODAL_MS = 280;

/** One width for every studio modal panel. */
export const MODAL_PANEL_WIDTH = "w-full max-w-2xl";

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
 * Shared modal chrome: backdrop fade + springy scale/slide panel.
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
  const reduce = useReducedMotion() ?? false;
  const panelRef = useRef<HTMLDivElement>(null);

  return (
    <AnimatePresence>
      {open ? (
        <motion.div
          key="modal-shell"
          className={cn(
            "fixed inset-0 flex items-center justify-center p-4",
            zClass,
            className,
          )}
          role="dialog"
          aria-modal="true"
          aria-labelledby={labelledBy}
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          exit={{ opacity: 0 }}
          transition={{
            duration: reduce ? 0.01 : 0.22,
            ease: STUDIO_EASE,
          }}
          onMouseDown={(e) => {
            if (backdropDisabled || !onClose) return;
            const panel = panelRef.current;
            if (panel && panel.contains(e.target as Node)) return;
            onClose();
          }}
        >
          <motion.div
            aria-hidden
            className="pointer-events-none absolute inset-0 bg-black/65"
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            transition={{
              duration: reduce ? 0.01 : 0.24,
              ease: STUDIO_EASE,
            }}
          />
          <motion.div
            ref={panelRef}
            className={cn(MODAL_PANEL_WIDTH, "relative")}
            initial={
              reduce
                ? { opacity: 0 }
                : { opacity: 0, y: 18, scale: 0.96 }
            }
            animate={{
              opacity: 1,
              y: 0,
              scale: 1,
            }}
            exit={
              reduce
                ? { opacity: 0 }
                : {
                    opacity: 0,
                    y: 12,
                    scale: 0.97,
                  }
            }
            transition={
              reduce
                ? { duration: 0.01 }
                : {
                    duration: 0.3,
                    ease: STUDIO_EASE,
                  }
            }
            onMouseDown={(e) => e.stopPropagation()}
          >
            {children}
          </motion.div>
        </motion.div>
      ) : null}
    </AnimatePresence>
  );
}
