import { cn } from "@/lib/utils";

interface SwitchProps {
  checked: boolean;
  onCheckedChange: (next: boolean) => void;
  disabled?: boolean;
  className?: string;
  title?: string;
  "aria-label"?: string;
}

/** Compact pill toggle with a vertically centered thumb in both states. */
export function Switch({
  checked,
  onCheckedChange,
  disabled,
  className,
  title,
  "aria-label": ariaLabel,
}: SwitchProps) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={ariaLabel}
      title={title}
      disabled={disabled}
      onClick={() => onCheckedChange(!checked)}
      className={cn(
        "relative box-border h-7 w-12 shrink-0 rounded-full border transition-colors",
        checked
          ? "border-[var(--color-accent)]/50 bg-[var(--color-accent)]"
          : "border-[var(--color-border)] bg-[var(--color-surface-2)]",
        disabled && "cursor-not-allowed opacity-50",
        className,
      )}
    >
      <span
        aria-hidden
        className={cn(
          "pointer-events-none absolute top-1/2 size-5 -translate-y-1/2 rounded-full bg-white shadow-[0_1px_2px_rgba(0,0,0,0.25)] transition-[left] duration-200 ease-out",
          // 2px inset from the track’s inner edge in both states
          checked ? "left-[calc(100%-1.375rem)]" : "left-0.5",
        )}
      />
    </button>
  );
}
