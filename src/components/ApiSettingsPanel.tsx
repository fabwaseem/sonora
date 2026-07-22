import { useCallback, useEffect, useMemo, useState } from "react";
import {
  ArrowSquareOut,
  Check,
  CircleNotch,
  Copy,
  Key,
  PlugsConnected,
  ShieldCheck,
} from "@phosphor-icons/react";
import { Button } from "@/components/ui/button";
import {
  fetchApiAccess,
  fetchApiCatalog,
  rotateApiKey,
  updateApiAccess,
  type ApiAccessState,
  type ApiCatalog,
  type ApiExample,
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
      <button
        type="button"
        role="switch"
        aria-checked={checked}
        disabled={disabled}
        onClick={() => onChange(!checked)}
        className={cn(
          "relative h-7 w-12 shrink-0 rounded-full border transition-colors",
          checked
            ? "border-[var(--color-accent)]/50 bg-[var(--color-accent)]"
            : "border-[var(--color-border)] bg-[var(--color-surface-2)]",
        )}
      >
        <span
          className={cn(
            "absolute top-0.5 left-0.5 h-5 w-5 rounded-full bg-white shadow transition-transform",
            checked && "translate-x-5",
          )}
        />
      </button>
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

function ExampleCard({ example }: { example: ApiExample }) {
  const [copied, setCopied] = useState(false);
  return (
    <div className="overflow-hidden rounded-[14px] border border-[var(--color-border)] bg-[var(--color-inset)]">
      <div className="flex items-start justify-between gap-3 border-b border-[var(--color-border)] px-3.5 py-3">
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-2">
            <span className="rounded-[6px] bg-[var(--color-accent-soft)] px-1.5 py-0.5 font-mono text-[10px] font-semibold text-[var(--color-accent)]">
              {example.method}
            </span>
            <span className="truncate font-mono text-[11px] text-[var(--color-muted)]">
              {example.path}
            </span>
          </div>
          <p className="mt-1 text-[13px] font-medium text-[var(--color-fg)]">
            {example.title}
          </p>
          <p className="mt-0.5 text-[12px] leading-relaxed text-[var(--color-muted)]">
            {example.description}
          </p>
        </div>
        <Button
          size="sm"
          variant="secondary"
          icon={copied ? Check : Copy}
          onClick={() => {
            void copyText(example.curl).then((ok) => {
              if (!ok) return;
              setCopied(true);
              window.setTimeout(() => setCopied(false), 1200);
            });
          }}
        >
          {copied ? "Copied" : "Copy"}
        </Button>
      </div>
      <pre className="overflow-x-auto p-3.5 font-mono text-[11px] leading-relaxed text-[var(--color-muted)] whitespace-pre-wrap">
        {example.curl}
      </pre>
    </div>
  );
}

export function ApiSettingsPanel({ backendUrl }: ApiSettingsPanelProps) {
  const [access, setAccess] = useState<ApiAccessState | null>(null);
  const [catalog, setCatalog] = useState<ApiCatalog | null>(null);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [saveMsg, setSaveMsg] = useState<string | null>(null);
  const [keyVisible, setKeyVisible] = useState(false);
  const [keyCopied, setKeyCopied] = useState(false);
  const [corsText, setCorsText] = useState("*");
  const [groupFilter, setGroupFilter] = useState<string>("all");

  const flash = (msg: string) => {
    setSaveMsg(msg);
    window.setTimeout(() => setSaveMsg(null), 1400);
  };

  const refresh = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const [a, c] = await Promise.all([
        fetchApiAccess(backendUrl),
        fetchApiCatalog(backendUrl),
      ]);
      setAccess(a);
      setCatalog(c);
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
      // Catalog examples embed the key — refresh after key-related changes.
      if ("api_key" in partial || "require_api_key" in partial) {
        const c = await fetchApiCatalog(backendUrl);
        setCatalog(c);
      }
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
      const c = await fetchApiCatalog(backendUrl);
      setCatalog(c);
      flash("Key rotated");
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  const groups = catalog?.groups ?? [];
  const examples = catalog?.examples ?? [];
  const filteredGroups = useMemo(() => {
    if (groupFilter === "all") return groups;
    return groups.filter((g) => g.id === groupFilter);
  }, [groupFilter, groups]);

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
    <div className="flex flex-col gap-8">
      <div>
        <div className="mb-1 inline-flex items-center gap-1.5 rounded-full border border-[var(--color-border)] bg-[var(--color-accent-soft)] px-2.5 py-0.5 text-[10px] font-semibold uppercase tracking-[0.14em] text-[var(--color-accent)]">
          <PlugsConnected size={11} weight="bold" />
          Local HTTP API
        </div>
        <h2 className="text-[15px] font-semibold tracking-tight text-[var(--color-fg)]">
          Use Sonora from any app or AI agent
        </h2>
        <p className="mt-1 max-w-2xl text-[12px] leading-relaxed text-[var(--color-muted)]">
          While Sonora is running, the full TTS + STT surface is available on
          your machine at{" "}
          <span className="font-mono text-[var(--color-fg)]">{displayBase}</span>
          . OpenAPI docs, curl examples, and every route are listed below.
          {saveMsg ? (
            <span className="ml-2 text-[var(--color-success)]">{saveMsg}</span>
          ) : null}
        </p>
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
        <div className="space-y-0 divide-y divide-[var(--color-border)]">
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
          hint="LAN and other apps must send X-API-Key or Authorization: Bearer. Loopback can stay open for the desktop UI."
          checked={Boolean(access?.require_api_key)}
          disabled={busy}
          onChange={(v) => void patch({ require_api_key: v })}
        />
        <ToggleRow
          label="Allow loopback without key"
          hint="Requests from 127.0.0.1 / ::1 skip auth so the studio keeps working."
          checked={Boolean(access?.allow_loopback_without_key)}
          disabled={busy}
          onChange={(v) => void patch({ allow_loopback_without_key: v })}
        />
        <ToggleRow
          label="Interactive docs (/docs)"
          hint="Swagger UI and OpenAPI schema. Restart Sonora after changing this."
          checked={Boolean(access?.docs_enabled)}
          disabled={busy}
          onChange={(v) => void patch({ docs_enabled: v })}
        />

        <div className="border-t border-[var(--color-border)] px-4 py-4">
          <div className="mb-2 flex items-center gap-2 text-[13px] font-medium text-[var(--color-fg)]">
            <Key size={14} />
            API key
          </div>
          <p className="mb-3 text-[12px] leading-relaxed text-[var(--color-muted)]">
            Send as{" "}
            <code className="rounded bg-[var(--color-surface)] px-1 font-mono text-[11px]">
              X-API-Key
            </code>{" "}
            or{" "}
            <code className="rounded bg-[var(--color-surface)] px-1 font-mono text-[11px]">
              Authorization: Bearer …
            </code>
            .
          </p>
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
            Comma-separated list, or <code className="font-mono text-[11px]">*</code>{" "}
            for any origin. Restart Sonora after changing.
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

      <section className="space-y-3">
        <div>
          <h3 className="text-[15px] font-semibold tracking-tight text-[var(--color-fg)]">
            Quick examples
          </h3>
          <p className="mt-1 text-[12px] text-[var(--color-muted)]">
            Copy-paste into a terminal, script, or agent tool.
          </p>
        </div>
        <div className="space-y-3">
          {examples.map((ex) => (
            <ExampleCard key={ex.title} example={ex} />
          ))}
        </div>
      </section>

      <section className="space-y-3">
        <div className="flex flex-wrap items-end justify-between gap-3">
          <div>
            <h3 className="text-[15px] font-semibold tracking-tight text-[var(--color-fg)]">
              All routes
            </h3>
            <p className="mt-1 text-[12px] text-[var(--color-muted)]">
              Complete HTTP surface exposed by the local backend.
            </p>
          </div>
          <select
            value={groupFilter}
            onChange={(e) => setGroupFilter(e.target.value)}
            className="h-9 rounded-[10px] border border-[var(--color-border)] bg-[var(--color-inset)] px-2.5 text-[12px] text-[var(--color-fg)] outline-none"
          >
            <option value="all">All groups</option>
            {groups.map((g) => (
              <option key={g.id} value={g.id}>
                {g.label}
              </option>
            ))}
          </select>
        </div>

        <div className="space-y-4">
          {filteredGroups.map((group) => (
            <div
              key={group.id}
              className="overflow-hidden rounded-[16px] border border-[var(--color-border)] bg-[var(--color-inset)]"
            >
              <div className="border-b border-[var(--color-border)] px-4 py-3">
                <h4 className="text-[13px] font-semibold text-[var(--color-fg)]">
                  {group.label}
                </h4>
                <p className="mt-0.5 text-[12px] text-[var(--color-muted)]">
                  {group.description}
                </p>
              </div>
              <ul className="divide-y divide-[var(--color-border)]">
                {group.routes.map((route) => (
                  <li
                    key={`${route.method}-${route.path}`}
                    className="flex flex-wrap items-baseline gap-x-3 gap-y-1 px-4 py-2.5"
                  >
                    <span className="w-16 shrink-0 font-mono text-[10px] font-semibold uppercase tracking-wide text-[var(--color-accent)]">
                      {route.method}
                    </span>
                    <span className="min-w-0 flex-1 font-mono text-[12px] text-[var(--color-fg)]">
                      {route.path}
                    </span>
                    <span className="w-full text-[11px] text-[var(--color-faint)] sm:w-auto sm:max-w-[40%]">
                      {route.summary}
                    </span>
                  </li>
                ))}
              </ul>
            </div>
          ))}
        </div>
      </section>

      <p className="pb-2 text-[11px] leading-relaxed text-[var(--color-faint)]">
        Tip for AI tools: point them at {displayBase}/openapi.json (when docs are
        enabled) or paste a curl example with your API key. The server listens on
        all interfaces (0.0.0.0:8880) while Sonora is running — keep API key
        protection on if you use a shared network.
      </p>
    </div>
  );
}
