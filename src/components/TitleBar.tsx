import { Minus, Square, X } from "@phosphor-icons/react";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";

interface TitleBarProps {
  className?: string;
}

export function TitleBar({ className }: TitleBarProps) {
  const win = getCurrentWindow();

  return (
    <div
      className={cn(
        "flex h-10 shrink-0 items-center justify-between gap-1 bg-[var(--color-bg)] px-2",
        className,
      )}
      data-tauri-drag-region
    >
      <div
        className="pointer-events-none flex items-center gap-2 pl-1"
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
        <div className="flex flex-col leading-none">
          <span className="text-[12px] font-semibold tracking-tight text-[var(--color-fg)]">
            Sonora
          </span>
          <span className="mt-0.5 text-[9px] font-medium uppercase tracking-[0.14em] text-[var(--color-faint)]">
            Studio
          </span>
        </div>
      </div>

      <div className="flex items-center gap-1">
        <Button
          variant="ghost"
          size="icon-sm"
          onClick={() => win.minimize()}
          title="Minimize"
          icon={Minus}
          className="border-transparent bg-transparent"
        />
        <Button
          variant="ghost"
          size="icon-sm"
          onClick={() => win.toggleMaximize()}
          title="Maximize"
          icon={Square}
          className="border-transparent bg-transparent"
        />
        <Button
          variant="ghost"
          size="icon-sm"
          onClick={() => win.close()}
          title="Close"
          icon={X}
          className="border-transparent bg-transparent hover:bg-[var(--color-danger)]/20 hover:text-[var(--color-danger)]"
        />
      </div>
    </div>
  );
}
