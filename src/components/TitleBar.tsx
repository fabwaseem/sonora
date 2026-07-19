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
        "flex h-10 shrink-0 items-center justify-end gap-1 bg-[var(--color-bg)] px-2",
        className,
      )}
      data-tauri-drag-region
    >
      <div className="flex-1" data-tauri-drag-region />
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
  );
}
