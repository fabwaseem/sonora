import { useEffect } from "react";
import { CheckCircle, WarningCircle, X } from "@phosphor-icons/react";
import { cn } from "@/lib/utils";

export type ToastAction = {
  label: string;
  onClick: () => void;
};

export type ToastItem = {
  id: string;
  title: string;
  body?: string;
  action?: ToastAction;
  tone?: "success" | "info" | "error";
};

interface ToastHostProps {
  toasts: ToastItem[];
  onDismiss: (id: string) => void;
}

export function ToastHost({ toasts, onDismiss }: ToastHostProps) {
  return (
    <div
      className="pointer-events-none fixed bottom-5 right-5 z-[80] flex w-[min(360px,calc(100vw-2rem))] flex-col gap-2"
      aria-live="polite"
    >
      {toasts.map((t) => (
        <ToastCard key={t.id} toast={t} onDismiss={() => onDismiss(t.id)} />
      ))}
    </div>
  );
}

function ToastCard({
  toast,
  onDismiss,
}: {
  toast: ToastItem;
  onDismiss: () => void;
}) {
  useEffect(() => {
    // Depend on toast.id only — a fresh onDismiss closure every render
    // would keep resetting the timer and the toast would never leave.
    const id = window.setTimeout(onDismiss, 4000);
    return () => window.clearTimeout(id);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- stable per toast
  }, [toast.id]);

  return (
    <div
      className={cn(
        "pointer-events-auto flex items-center gap-3 rounded-[16px] border border-[var(--color-border)] bg-[var(--color-surface-2)] p-3.5 shadow-[var(--shadow-frost)]",
        "animate-[toast-in_0.35s_cubic-bezier(0.16,1,0.3,1)_both]",
      )}
      role="status"
    >
      <div
        className={cn(
          "flex h-8 w-8 shrink-0 items-center justify-center rounded-full",
          toast.tone === "error"
            ? "bg-[var(--color-danger)]/15 text-[var(--color-danger)]"
            : toast.tone === "info"
              ? "bg-white/5 text-[var(--color-muted)]"
              : "bg-[var(--color-success)]/15 text-[var(--color-success)]",
        )}
      >
        {toast.tone === "error" ? (
          <WarningCircle size={18} weight="fill" />
        ) : (
          <CheckCircle size={18} weight="fill" />
        )}
      </div>
      <div className="min-w-0 flex-1">
        <div className="text-[13px] font-medium text-[var(--color-fg)]">
          {toast.title}
        </div>
        {toast.body ? (
          <p className="mt-0.5 truncate text-[12px] leading-snug text-[var(--color-muted)]">
            {toast.body}
          </p>
        ) : null}
      </div>
      {toast.action ? (
        <button
          type="button"
          className="inline-flex h-8 shrink-0 items-center rounded-full bg-[var(--color-accent)] px-3 text-[12px] font-medium text-white transition-opacity hover:opacity-90"
          onClick={() => {
            toast.action?.onClick();
            onDismiss();
          }}
        >
          {toast.action.label}
        </button>
      ) : null}
      <button
        type="button"
        className="shrink-0 rounded-md p-1 text-[var(--color-faint)] transition-colors hover:bg-white/5 hover:text-[var(--color-fg)]"
        aria-label="Dismiss"
        onClick={onDismiss}
      >
        <X size={14} weight="bold" />
      </button>
    </div>
  );
}
