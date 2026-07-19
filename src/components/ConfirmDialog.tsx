import { WarningCircle, X } from "@phosphor-icons/react";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";

interface ConfirmDialogProps {
  open: boolean;
  title: string;
  body: string;
  confirmLabel?: string;
  cancelLabel?: string;
  danger?: boolean;
  busy?: boolean;
  onConfirm: () => void;
  onCancel: () => void;
}

export function ConfirmDialog({
  open,
  title,
  body,
  confirmLabel = "Delete",
  cancelLabel = "Cancel",
  danger = true,
  busy = false,
  onConfirm,
  onCancel,
}: ConfirmDialogProps) {
  if (!open) return null;

  return (
    <div
      className="fixed inset-0 z-[90] flex items-center justify-center p-4"
      role="presentation"
    >
      <button
        type="button"
        className="absolute inset-0 bg-black/65 backdrop-blur-[2px]"
        aria-label="Dismiss"
        onClick={onCancel}
        disabled={busy}
      />
      <div
        role="alertdialog"
        aria-modal="true"
        aria-labelledby="confirm-title"
        aria-describedby="confirm-body"
        className="relative w-full max-w-[380px] rounded-[20px] border border-[var(--color-border)] bg-[var(--color-surface-2)] p-5 shadow-[var(--shadow-frost)]"
      >
        <button
          type="button"
          className="absolute right-3 top-3 rounded-md p-1 text-[var(--color-faint)] transition-colors hover:bg-white/5 hover:text-[var(--color-fg)]"
          onClick={onCancel}
          disabled={busy}
          aria-label="Close"
        >
          <X size={14} weight="bold" />
        </button>

        <div className="flex gap-3 pr-6">
          <div
            className={cn(
              "mt-0.5 flex h-10 w-10 shrink-0 items-center justify-center rounded-full",
              danger
                ? "bg-[var(--color-danger)]/15 text-[var(--color-danger)]"
                : "bg-[var(--color-accent-soft)] text-[var(--color-accent)]",
            )}
          >
            <WarningCircle size={22} weight="fill" />
          </div>
          <div className="min-w-0">
            <h2
              id="confirm-title"
              className="text-[15px] font-semibold tracking-tight text-[var(--color-fg)]"
            >
              {title}
            </h2>
            <p
              id="confirm-body"
              className="mt-1.5 text-[13px] leading-relaxed text-[var(--color-muted)]"
            >
              {body}
            </p>
          </div>
        </div>

        <div className="mt-5 flex justify-end gap-2">
          <Button variant="secondary" onClick={onCancel} disabled={busy}>
            {cancelLabel}
          </Button>
          <Button
            variant={danger ? "danger" : "default"}
            onClick={onConfirm}
            disabled={busy}
          >
            {busy ? "Working…" : confirmLabel}
          </Button>
        </div>
      </div>
    </div>
  );
}
