import { useCallback, useEffect, useState } from "react";
import {
  ArrowSquareOut,
  Check,
  CircleNotch,
  Copy,
  Key,
  ShieldCheck,
} from "@phosphor-icons/react";
import { Button } from "@/components/ui/button";
import { Switch } from "@/components/ui/switch";
import {
  fetchApiAccess,
  rotateApiKey,
  updateApiAccess,
  type ApiAccessState,
} from "@/lib/apiAccess";
import { cn } from "@/lib/utils";
import { openUrl } from "@tauri-apps/plugin-opener";

interface ApiSettingsPanelProps {
  backendUrl: string;
}

function ToggleRow({
  label,
  hint,
  checked,
  onChange,
  disabled,
}: {
  label: string;
  hint: string;
  checked: boolean;
  onChange: (v: boolean) => void;
  disabled?: boolean;
}) {
  return (
    <label
      className={cn(
        "flex cursor-pointer items-center justify-between gap-4 px-4 py-4 transition-colors hover:bg-[var(--color-surface-2)]/40",
        disabled && "pointer-events-none opacity-50",
      )}
    >
      <div className="min-w-0">
        <span className="block text-[13px] font-medium text-[var(--color-fg)]">
          {label}
        </span>
        <span className="mt-1 block text-[12px] leading-relaxed text-[var(--color-muted)]">
          {hint}
        </span>
      </div>
      <Switch
        checked={checked}
        onCheckedChange={onChange}
        disabled={disabled}
      />
    </label>
  );
}

async function copyText(text: string) {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    return false;
  }
}

export function ApiSettingsPanel({ backendUrl }: ApiSettingsPanelProps) {
  const [access, setAccess] = useState<ApiAccessState | null>(null);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [saveMsg, setSaveMsg] = useState<string | null>(null);
  const [keyVisible, setKeyVisible] = useState(false);
  const [keyCopied, setKeyCopied] = useState(false);
  const [corsText, setCorsText] = useState("*");

  const flash = (msg: string) => {
    setSaveMsg(msg);
    window.setTimeout(() => setSaveMsg(null), 1400);
  };

  const refresh = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const a = await fetchApiAccess(backendUrl);
      setAccess(a);
      setCorsText(a.cors_origins.join(", "));
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setLoading(false);
    }
  }, [backendUrl]);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  const patch = async (partial: Parameters<typeof updateApiAccess>[1]) => {
    setBusy(true);
    setError(null);
    try {
      const next = await updateApiAccess(backendUrl, partial);
      setAccess(next);
      setCorsText(next.cors_origins.join(", "));
      flash("Saved");
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  const onRotate = async () => {
    setBusy(true);
    setError(null);
    try {
      const next = await rotateApiKey(backendUrl);
      setAccess(next);
      setKeyVisible(true);
      flash("Key rotated");
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  const displayBase = access?.base_url || backendUrl.replace(/\/$/, "");

  if (loading) {
    return (
      <div className="flex items-center justify-center gap-2 py-16 text-[13px] text-[var(--color-muted)]">
        <CircleNotch size={16} className="animate-spin" />
        Loading API…
      </div>
    );
  }

  return (
    <div className="flex flex-col gap-6">
      <div className="flex items-baseline justify-between gap-3">
        <div>
          <h2 className="text-[15px] font-semibold tracking-tight text-[var(--color-fg)]">
            Local API
          </h2>
          <p className="mt-1 text-[12px] text-[var(--color-muted)]">
            Auth, docs, and CORS for external clients.
            {saveMsg ? (
              <span className="ml-2 text-[var(--color-success)]">{saveMsg}</span>
            ) : null}
          </p>
        </div>
      </div>

      {error ? (
        <div className="rounded-[12px] border border-[var(--color-danger)]/30 bg-[var(--color-danger)]/10 px-3.5 py-3 text-[12px] text-[var(--color-danger)]">
          {error}
        </div>
      ) : null}

      <section className="overflow-hidden rounded-[16px] border border-[var(--color-border)] bg-[var(--color-inset)]">
        <div className="border-b border-[var(--color-border)] px-4 py-3">
          <h3 className="text-[13px] font-semibold text-[var(--color-fg)]">
            Connection
          </h3>
        </div>
        <div className="flex flex-wrap items-center justify-between gap-3 px-4 py-3.5">
          <div>
            <div className="text-[12px] text-[var(--color-muted)]">Base URL</div>
            <div className="mt-0.5 font-mono text-[13px] text-[var(--color-fg)]">
              {displayBase}
            </div>
          </div>
          <div className="flex flex-wrap gap-2">
            <Button
              size="sm"
              variant="secondary"
              icon={Copy}
              onClick={() => {
                void copyText(displayBase).then((ok) => ok && flash("Copied"));
              }}
            >
              Copy URL
            </Button>
            {access?.docs_url ? (
              <Button
                size="sm"
                variant="secondary"
                icon={ArrowSquareOut}
                onClick={() => {
                  void openUrl(access.docs_url!);
                }}
              >
                Open /docs
              </Button>
            ) : null}
          </div>
        </div>
      </section>

      <section className="overflow-hidden rounded-[16px] border border-[var(--color-border)] bg-[var(--color-inset)]">
        <div className="flex items-center gap-2 border-b border-[var(--color-border)] px-4 py-3">
          <ShieldCheck size={14} className="text-[var(--color-accent)]" />
          <h3 className="text-[13px] font-semibold text-[var(--color-fg)]">
            Security
          </h3>
        </div>
        <ToggleRow
          label="Require API key for remote clients"
          hint="LAN clients must send X-API-Key or Authorization: Bearer."
          checked={Boolean(access?.require_api_key)}
          disabled={busy}
          onChange={(v) => void patch({ require_api_key: v })}
        />
        <ToggleRow
          label="Allow loopback without key"
          hint="127.0.0.1 / ::1 skip auth so the studio keeps working."
          checked={Boolean(access?.allow_loopback_without_key)}
          disabled={busy}
          onChange={(v) => void patch({ allow_loopback_without_key: v })}
        />
        <ToggleRow
          label="Interactive docs (/docs)"
          hint="Swagger UI and OpenAPI. Restart Sonora after changing."
          checked={Boolean(access?.docs_enabled)}
          disabled={busy}
          onChange={(v) => void patch({ docs_enabled: v })}
        />

        <div className="border-t border-[var(--color-border)] px-4 py-4">
          <div className="mb-2 flex items-center gap-2 text-[13px] font-medium text-[var(--color-fg)]">
            <Key size={14} />
            API key
          </div>
          <div className="flex flex-col gap-2 sm:flex-row sm:items-center">
            <input
              readOnly
              type={keyVisible ? "text" : "password"}
              value={access?.api_key ?? ""}
              className="h-10 min-w-0 flex-1 rounded-[10px] border border-[var(--color-border)] bg-[var(--color-surface)] px-3 font-mono text-[12px] text-[var(--color-fg)] outline-none"
            />
            <div className="flex flex-wrap gap-2">
              <Button
                size="sm"
                variant="secondary"
                onClick={() => setKeyVisible((v) => !v)}
              >
                {keyVisible ? "Hide" : "Show"}
              </Button>
              <Button
                size="sm"
                variant="secondary"
                icon={keyCopied ? Check : Copy}
                disabled={!access?.api_key}
                onClick={() => {
                  if (!access?.api_key) return;
                  void copyText(access.api_key).then((ok) => {
                    if (!ok) return;
                    setKeyCopied(true);
                    window.setTimeout(() => setKeyCopied(false), 1200);
                  });
                }}
              >
                {keyCopied ? "Copied" : "Copy"}
              </Button>
              <Button
                size="sm"
                variant="secondary"
                disabled={busy}
                onClick={() => void onRotate()}
              >
                Rotate
              </Button>
            </div>
          </div>
        </div>

        <div className="border-t border-[var(--color-border)] px-4 py-4">
          <div className="mb-1 text-[13px] font-medium text-[var(--color-fg)]">
            CORS origins
          </div>
          <p className="mb-2 text-[12px] text-[var(--color-muted)]">
            Comma-separated, or{" "}
            <code className="font-mono text-[11px]">*</code>. Restart after
            changing.
          </p>
          <div className="flex flex-col gap-2 sm:flex-row">
            <input
              value={corsText}
              onChange={(e) => setCorsText(e.target.value)}
              className="h-10 min-w-0 flex-1 rounded-[10px] border border-[var(--color-border)] bg-[var(--color-surface)] px-3 font-mono text-[12px] text-[var(--color-fg)] outline-none"
              placeholder="* or https://app.example.com"
            />
            <Button
              size="sm"
              disabled={busy}
              onClick={() => {
                const origins = corsText
                  .split(",")
                  .map((s) => s.trim())
                  .filter(Boolean);
                void patch({ cors_origins: origins.length ? origins : ["*"] });
              }}
            >
              Save CORS
            </Button>
          </div>
        </div>
      </section>
    </div>
  );
}
