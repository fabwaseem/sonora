import {
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type KeyboardEvent,
} from "react";
import { createPortal } from "react-dom";
import { CaretDown, Check } from "@phosphor-icons/react";
import { cn } from "@/lib/utils";

export interface SelectOption {
  value: string;
  label: string;
  disabled?: boolean;
}

export interface SelectProps {
  value: string;
  options: SelectOption[];
  onChange: (value: string) => void;
  placeholder?: string;
  disabled?: boolean;
  className?: string;
  /** Trigger shape. Default matches most studio controls. */
  shape?: "pill" | "soft" | "square";
  size?: "sm" | "md";
  /** Optional id for the trigger (label htmlFor). */
  id?: string;
  "aria-label"?: string;
}

const SHAPE: Record<NonNullable<SelectProps["shape"]>, string> = {
  pill: "rounded-full",
  soft: "rounded-[10px]",
  square: "rounded-[12px]",
};

const SIZE: Record<NonNullable<SelectProps["size"]>, string> = {
  sm: "h-8 py-1.5 text-[12px]",
  md: "h-10 py-2 text-[13px]",
};

const GAP = 6;
const VIEW_PAD = 8;
const MAX_MENU_H = 240;

type MenuPos = {
  left: number;
  width: number;
  maxHeight: number;
  side: "top" | "bottom";
  top?: number;
  bottom?: number;
};

function positionMenu(
  trigger: DOMRect,
  contentHeight: number,
): MenuPos {
  const vw = window.innerWidth;
  const vh = window.innerHeight;
  const width = trigger.width;
  let left = trigger.left;
  left = Math.min(left, vw - width - VIEW_PAD);
  left = Math.max(VIEW_PAD, left);

  const spaceBelow = vh - trigger.bottom - GAP - VIEW_PAD;
  const spaceAbove = trigger.top - GAP - VIEW_PAD;
  const preferred = Math.min(contentHeight || MAX_MENU_H, MAX_MENU_H);
  const placeBelow =
    spaceBelow >= preferred || spaceBelow >= spaceAbove;

  if (placeBelow) {
    return {
      left,
      width,
      maxHeight: Math.min(MAX_MENU_H, Math.max(96, spaceBelow)),
      side: "bottom",
      top: trigger.bottom + GAP,
    };
  }

  return {
    left,
    width,
    maxHeight: Math.min(MAX_MENU_H, Math.max(96, spaceAbove)),
    side: "top",
    bottom: vh - trigger.top + GAP,
  };
}

export function Select({
  value,
  options,
  onChange,
  placeholder = "Select…",
  disabled = false,
  className,
  shape = "soft",
  size = "md",
  id,
  "aria-label": ariaLabel,
}: SelectProps) {
  const listId = useId();
  const triggerRef = useRef<HTMLButtonElement>(null);
  const listRef = useRef<HTMLUListElement>(null);
  const [open, setOpen] = useState(false);
  const [activeIndex, setActiveIndex] = useState(-1);
  const [pos, setPos] = useState<MenuPos | null>(null);

  const selected = useMemo(
    () => options.find((o) => o.value === value) ?? null,
    [options, value],
  );

  const enabledIndexes = useMemo(
    () =>
      options
        .map((o, i) => (o.disabled ? -1 : i))
        .filter((i) => i >= 0),
    [options],
  );

  const close = useCallback(() => {
    setOpen(false);
    setActiveIndex(-1);
    setPos(null);
  }, []);

  const openMenu = useCallback(() => {
    if (disabled) return;
    setOpen(true);
    const current = options.findIndex((o) => o.value === value && !o.disabled);
    setActiveIndex(current >= 0 ? current : (enabledIndexes[0] ?? -1));
  }, [disabled, enabledIndexes, options, value]);

  const pick = useCallback(
    (next: string) => {
      onChange(next);
      close();
    },
    [close, onChange],
  );

  const updatePosition = useCallback(() => {
    const trigger = triggerRef.current;
    if (!trigger) return;
    const rect = trigger.getBoundingClientRect();
    const measured = listRef.current?.scrollHeight ?? 0;
    setPos(positionMenu(rect, measured));
  }, []);

  useLayoutEffect(() => {
    if (!open) return;
    updatePosition();
    // Re-measure after paint so content height is known for flip.
    const raf = requestAnimationFrame(() => updatePosition());
    return () => cancelAnimationFrame(raf);
  }, [open, options, updatePosition]);

  useEffect(() => {
    if (!open) return;
    const onReposition = () => updatePosition();
    window.addEventListener("resize", onReposition);
    // Capture scroll from any scrollable ancestor (modals, panels).
    window.addEventListener("scroll", onReposition, true);
    return () => {
      window.removeEventListener("resize", onReposition);
      window.removeEventListener("scroll", onReposition, true);
    };
  }, [open, updatePosition]);

  useEffect(() => {
    if (!open) return;
    const onDoc = (e: MouseEvent) => {
      const t = e.target as Node;
      if (triggerRef.current?.contains(t)) return;
      if (listRef.current?.contains(t)) return;
      close();
    };
    const onKey = (e: globalThis.KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        close();
        triggerRef.current?.focus();
      }
    };
    document.addEventListener("mousedown", onDoc);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onDoc);
      document.removeEventListener("keydown", onKey);
    };
  }, [close, open]);

  useEffect(() => {
    if (!open) return;
    listRef.current?.focus();
  }, [open]);

  useEffect(() => {
    if (!open || activeIndex < 0) return;
    const el = listRef.current?.querySelector<HTMLElement>(
      `[data-index="${activeIndex}"]`,
    );
    el?.scrollIntoView({ block: "nearest" });
  }, [activeIndex, open]);

  const onTriggerKeyDown = (e: KeyboardEvent<HTMLButtonElement>) => {
    if (disabled) return;
    if (e.key === "ArrowDown" || e.key === "Enter" || e.key === " ") {
      e.preventDefault();
      if (!open) openMenu();
      else if (e.key === "ArrowDown" && enabledIndexes.length) {
        setActiveIndex(enabledIndexes[0]!);
      }
    }
    if (e.key === "ArrowUp" && !open) {
      e.preventDefault();
      openMenu();
    }
  };

  const onListKeyDown = (e: KeyboardEvent<HTMLUListElement>) => {
    if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      e.preventDefault();
      if (!enabledIndexes.length) return;
      const posIdx = enabledIndexes.indexOf(activeIndex);
      const nextPos =
        e.key === "ArrowDown"
          ? (posIdx + 1) % enabledIndexes.length
          : (posIdx - 1 + enabledIndexes.length) % enabledIndexes.length;
      setActiveIndex(enabledIndexes[nextPos]!);
      return;
    }
    if (e.key === "Home") {
      e.preventDefault();
      if (enabledIndexes[0] != null) setActiveIndex(enabledIndexes[0]);
      return;
    }
    if (e.key === "End") {
      e.preventDefault();
      const last = enabledIndexes[enabledIndexes.length - 1];
      if (last != null) setActiveIndex(last);
      return;
    }
    if (e.key === "Enter" || e.key === " ") {
      e.preventDefault();
      const opt = options[activeIndex];
      if (opt && !opt.disabled) pick(opt.value);
      return;
    }
    if (e.key === "Tab") {
      close();
    }
    if (e.key === "Escape") {
      e.preventDefault();
      close();
      triggerRef.current?.focus();
    }
  };

  const menuStyle: CSSProperties | undefined = pos
    ? {
        position: "fixed",
        left: pos.left,
        width: pos.width,
        maxHeight: pos.maxHeight,
        top: pos.top,
        bottom: pos.bottom,
        zIndex: 200,
      }
    : undefined;

  const menu =
    open && typeof document !== "undefined"
      ? createPortal(
          <ul
            ref={listRef}
            id={listId}
            role="listbox"
            tabIndex={-1}
            data-side={pos?.side ?? "bottom"}
            aria-activedescendant={
              activeIndex >= 0 ? `${listId}-opt-${activeIndex}` : undefined
            }
            onKeyDown={onListKeyDown}
            style={menuStyle}
            className={cn(
              "overflow-auto border border-[var(--color-border)] bg-[var(--color-surface)] p-1",
              "rounded-[12px] shadow-[0_12px_40px_rgba(0,0,0,0.45)] outline-none",
              !pos && "invisible",
            )}
          >
            {options.map((opt, index) => {
              const isSelected = opt.value === value;
              const isActive = index === activeIndex;
              return (
                <li
                  key={`${opt.value}::${index}`}
                  id={`${listId}-opt-${index}`}
                  data-index={index}
                  role="option"
                  aria-selected={isSelected}
                  aria-disabled={opt.disabled || undefined}
                  className={cn(
                    "flex cursor-pointer items-center gap-2 rounded-[8px] px-2.5 py-2 text-[13px] text-[var(--color-fg)]",
                    opt.disabled && "cursor-not-allowed opacity-40",
                    !opt.disabled && isActive && "bg-[var(--color-accent-soft)]",
                    !opt.disabled &&
                      !isActive &&
                      "hover:bg-[var(--color-inset)]",
                    isSelected && "font-medium",
                  )}
                  onMouseEnter={() => {
                    if (!opt.disabled) setActiveIndex(index);
                  }}
                  onMouseDown={(e) => e.preventDefault()}
                  onClick={() => {
                    if (!opt.disabled) pick(opt.value);
                  }}
                >
                  <span className="min-w-0 flex-1 truncate">{opt.label}</span>
                  {isSelected ? (
                    <Check
                      size={14}
                      weight="bold"
                      className="shrink-0 text-[var(--color-accent)]"
                    />
                  ) : (
                    <span className="h-3.5 w-3.5 shrink-0" />
                  )}
                </li>
              );
            })}
          </ul>,
          document.body,
        )
      : null;

  return (
    <div className={cn("relative w-full", className)}>
      <button
        ref={triggerRef}
        id={id}
        type="button"
        disabled={disabled}
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-controls={listId}
        aria-label={ariaLabel}
        onClick={() => (open ? close() : openMenu())}
        onKeyDown={onTriggerKeyDown}
        className={cn(
          "flex w-full items-center justify-between gap-2 border border-[var(--color-border)] bg-[var(--color-surface-2)] pl-3 pr-2.5 text-left text-[var(--color-fg)] outline-none transition-colors",
          "hover:border-[var(--color-border-strong)] focus-visible:border-[var(--color-accent)]/50 focus-visible:ring-1 focus-visible:ring-[var(--color-accent)]/40",
          "disabled:cursor-not-allowed disabled:opacity-50",
          SHAPE[shape],
          SIZE[size],
          open && "border-[var(--color-accent)]/45",
        )}
      >
        <span
          className={cn(
            "min-w-0 flex-1 truncate",
            !selected && "text-[var(--color-muted)]",
          )}
        >
          {selected?.label ?? placeholder}
        </span>
        <CaretDown
          size={12}
          weight="bold"
          className={cn(
            "shrink-0 text-[var(--color-faint)] transition-transform duration-150",
            open && "rotate-180",
          )}
        />
      </button>
      {menu}
    </div>
  );
}
