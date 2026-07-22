import {
  DownloadSimple,
  Minus,
  SidebarSimple,
  Square,
  X,
} from "@phosphor-icons/react";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { AnimatePresence, motion, useReducedMotion } from "motion/react";
import { Button } from "@/components/ui/button";
import { studioRailTransition } from "@/lib/studioMotion";
import { cn } from "@/lib/utils";

/** Button (32) + gap before logo (8). */
const SHOW_SLOT = 40;

interface TitleBarProps {
  className?: string;
  /** When true, show control to restore the studio left nav. */
  showSidebarButton?: boolean;
  onShowSidebar?: () => void;
  /** Downloads control (studio ready). */
  showDownloadsButton?: boolean;
  /** Active + queued download count for the badge. */
  downloadCount?: number;
  /** True while a download/install is running (spins the icon). */
  downloadActive?: boolean;
  onOpenDownloads?: () => void;
}

export function TitleBar({
  className,
  showSidebarButton = false,
  onShowSidebar,
  showDownloadsButton = false,
  downloadCount = 0,
  downloadActive = false,
  onOpenDownloads,
}: TitleBarProps) {
  const win = getCurrentWindow();
  const reduce = useReducedMotion() ?? false;
  const transition = reduce ? { duration: 0.01 } : studioRailTransition;
  const badge = Math.min(99, Math.max(0, downloadCount));

  return (
    <div
      className={cn(
        "relative z-20 mx-3 mt-3 mb-0 flex h-11 shrink-0 items-center justify-between gap-1 overflow-visible rounded-[var(--radius-xl)] border border-[var(--color-border)] bg-[var(--color-surface)] px-3",
        className,
      )}
      data-tauri-drag-region
    >
      <div
        className="flex min-w-0 items-center overflow-hidden pl-0.5"
        data-tauri-drag-region
      >
        <AnimatePresence initial={false}>
          {showSidebarButton ? (
            <motion.div
              key="show-sidebar-slot"
              initial={reduce ? false : { width: 0, opacity: 0, x: -14 }}
              animate={{ width: SHOW_SLOT, opacity: 1, x: 0 }}
              exit={
                reduce
                  ? { width: 0, opacity: 0 }
                  : { width: 0, opacity: 0, x: -14 }
              }
              transition={transition}
              className="overflow-hidden"
            >
              <button
                type="button"
                onClick={onShowSidebar}
                title="Show sidebar"
                aria-label="Show sidebar"
                className="pointer-events-auto inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-[8px] text-[var(--color-muted)] transition-colors hover:bg-[var(--color-inset)] hover:text-[var(--color-fg)]"
              >
                <SidebarSimple size={16} weight="bold" />
              </button>
            </motion.div>
          ) : null}
        </AnimatePresence>

        <motion.div
          layout
          transition={transition}
          className="pointer-events-none flex items-center gap-2.5"
          data-tauri-drag-region
        >
          <img
            src="/logo.svg"
            alt=""
            width={26}
            height={26}
            className="h-[26px] w-[26px] rounded-[8px] shadow-[0_0_0_1px_var(--color-border)]"
            draggable={false}
          />
          <div className="flex flex-col gap-1 leading-none">
            <span className="text-[12px] font-semibold tracking-tight text-[var(--color-fg)]">
              Sonora
            </span>
            <span className="text-[9px] font-medium uppercase tracking-[0.14em] text-[var(--color-faint)]">
              Studio
            </span>
          </div>
        </motion.div>
      </div>

      <div className="flex items-center gap-0.5">
        {showDownloadsButton ? (
          <button
            type="button"
            onClick={onOpenDownloads}
            title={
              badge > 0
                ? `Downloads (${badge})`
                : "Downloads"
            }
            aria-label={
              badge > 0 ? `Downloads, ${badge} in progress` : "Downloads"
            }
            className={cn(
              "relative inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-full text-[var(--color-muted)] transition-colors hover:bg-[var(--color-inset)] hover:text-[var(--color-fg)]",
              downloadActive && "text-[var(--color-accent)]",
            )}
          >
            <DownloadSimple
              size={16}
              weight={downloadActive || badge > 0 ? "bold" : "regular"}
              className={cn(downloadActive && "animate-pulse")}
            />
            {badge > 0 ? (
              <span className="absolute -right-0.5 -top-0.5 flex h-[15px] min-w-[15px] items-center justify-center rounded-full bg-[var(--color-accent)] px-1 text-[9px] font-semibold leading-none text-white shadow-[0_0_0_2px_var(--color-surface)]">
                {badge}
              </span>
            ) : null}
          </button>
        ) : null}
        <Button
          variant="ghost"
          size="icon-sm"
          onClick={() => win.minimize()}
          title="Minimize"
          icon={Minus}
          className="rounded-full border-transparent bg-transparent"
        />
        <Button
          variant="ghost"
          size="icon-sm"
          onClick={() => win.toggleMaximize()}
          title="Maximize"
          icon={Square}
          className="rounded-full border-transparent bg-transparent"
        />
        <Button
          variant="ghost"
          size="icon-sm"
          onClick={() => win.close()}
          title="Close"
          icon={X}
          className="rounded-full border-transparent bg-transparent hover:bg-[var(--color-danger)]/20 hover:text-[var(--color-danger)]"
        />
      </div>
    </div>
  );
}
