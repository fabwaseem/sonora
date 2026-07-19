import { useEffect, useState, type ReactNode } from "react";
import { cn } from "@/lib/utils";

/**
 * Keeps children mounted through the exit animation so the global
 * transport can slide down before unmounting.
 */
export function GlobalTransportHost({
  open,
  children,
}: {
  open: boolean;
  children: ReactNode;
}) {
  const [mounted, setMounted] = useState(open);
  const [phase, setPhase] = useState<"in" | "out">(open ? "in" : "out");

  useEffect(() => {
    if (open) {
      setMounted(true);
      setPhase("in");
      return;
    }
    if (mounted) setPhase("out");
  }, [open, mounted]);

  if (!mounted) return null;

  return (
    <div
      className={cn(
        "shrink-0 px-3 pb-3",
        phase === "in" ? "global-transport-in" : "global-transport-out",
      )}
      onAnimationEnd={() => {
        if (phase === "out") setMounted(false);
      }}
    >
      {children}
    </div>
  );
}
