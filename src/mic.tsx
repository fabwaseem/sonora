import React from "react";
import ReactDOM from "react-dom/client";
import { emit, listen } from "@tauri-apps/api/event";
import { Menu, MenuItem, PredefinedMenuItem } from "@tauri-apps/api/menu";
import { getCurrentWindow } from "@tauri-apps/api/window";

/** Do NOT import index.css — it paints body black and breaks transparency. */

const SIZE = 56;

function MicIcon({ active }: { active: boolean }) {
  return (
    <svg width="22" height="22" viewBox="0 0 256 256" fill="currentColor" aria-hidden>
      {active ? (
        <rect x="60" y="60" width="136" height="136" rx="24" />
      ) : (
        <>
          <path d="M128 176a48.05 48.05 0 0 0 48-48V64a48 48 0 0 0-96 0v64a48.05 48.05 0 0 0 48 48Z" />
          <path d="M200 128a8 8 0 0 0-16 0 56 56 0 0 1-112 0 8 8 0 0 0-16 0 72.08 72.08 0 0 0 64 71.55V232a8 8 0 0 0 16 0v-32.45A72.08 72.08 0 0 0 200 128Z" />
        </>
      )}
    </svg>
  );
}

function MicFab() {
  const win = React.useMemo(() => getCurrentWindow(), []);
  const [active, setActive] = React.useState(false);
  const [busy, setBusy] = React.useState(false);
  const [level, setLevel] = React.useState(0);
  const [hover, setHover] = React.useState(false);
  const drag = React.useRef<{
    x: number;
    y: number;
    moved: boolean;
  } | null>(null);
  const activeRef = React.useRef(active);
  activeRef.current = active;

  React.useEffect(() => {
    document.documentElement.style.background = "transparent";
    document.body.style.background = "transparent";
    // Force WebView clear fill (Windows otherwise paints a dark rect).
    void win.setBackgroundColor({ red: 0, green: 0, blue: 0, alpha: 0 }).catch(() => undefined);

    const blockBrowserMenu = (e: Event) => e.preventDefault();
    document.addEventListener("contextmenu", blockBrowserMenu);
    document.addEventListener("dragstart", blockBrowserMenu);
    return () => {
      document.removeEventListener("contextmenu", blockBrowserMenu);
      document.removeEventListener("dragstart", blockBrowserMenu);
    };
  }, [win]);

  React.useEffect(() => {
    let un: (() => void) | undefined;
    void listen<{ phase?: string; level?: number }>("dictation://status", (e) => {
      const phase = e.payload?.phase ?? "idle";
      setActive(phase === "listening" || phase === "busy");
      setBusy(phase === "busy");
      if (typeof e.payload?.level === "number") {
        setLevel(Math.max(0, Math.min(1, e.payload.level)));
      }
    }).then((fn) => {
      un = fn;
    });
    return () => un?.();
  }, []);

  const openMenu = React.useCallback(async () => {
    const listening = activeRef.current;
    const menu = await Menu.new({
      items: [
        await MenuItem.new({
          id: "toggle",
          text: listening ? "Stop dictation" : "Start dictation",
          action: () => {
            void emit("dictation://toggle");
          },
        }),
        await MenuItem.new({
          id: "open",
          text: "Open Sonora",
          action: () => {
            void emit("dictation://open-main");
          },
        }),
        await PredefinedMenuItem.new({ item: "Separator" }),
        await MenuItem.new({
          id: "hide",
          text: "Hide floating mic",
          action: () => {
            void emit("dictation://mic-hide");
          },
        }),
      ],
    });
    await menu.popup(undefined, win);
  }, [win]);

  const ring = active ? 0.28 + level * 0.45 : hover ? 0.16 : 0.08;

  return (
    <div className="mic-root">
      <button
        type="button"
        className={`mic-fab${active ? " is-active" : ""}${busy ? " is-busy" : ""}`}
        title={
          active
            ? "Left-click: stop · Drag to move · Right-click: options"
            : "Left-click: start · Drag to move · Right-click: options"
        }
        aria-label={active ? "Stop dictation" : "Start dictation"}
        aria-pressed={active}
        style={{ "--mic-ring": String(ring) } as React.CSSProperties}
        onPointerDown={(e) => {
          // Left button only — right-click must not start a drag/toggle path.
          if (e.button !== 0) return;
          drag.current = { x: e.clientX, y: e.clientY, moved: false };
          (e.currentTarget as HTMLButtonElement).setPointerCapture(e.pointerId);
        }}
        onPointerMove={(e) => {
          if (e.button !== 0 && e.buttons !== 1) return;
          const d = drag.current;
          if (!d || d.moved) return;
          if (Math.hypot(e.clientX - d.x, e.clientY - d.y) < 5) return;
          d.moved = true;
          void win.startDragging();
        }}
        onPointerUp={(e) => {
          // Dictation toggles on left-click only.
          if (e.button !== 0) {
            drag.current = null;
            return;
          }
          const d = drag.current;
          drag.current = null;
          try {
            (e.currentTarget as HTMLButtonElement).releasePointerCapture(e.pointerId);
          } catch {
            /* ignore */
          }
          if (d?.moved) return;
          void emit("dictation://toggle");
        }}
        onPointerCancel={() => {
          drag.current = null;
        }}
        onContextMenu={(e) => {
          e.preventDefault();
          e.stopPropagation();
          drag.current = null;
          void openMenu();
        }}
        onMouseEnter={() => setHover(true)}
        onMouseLeave={() => setHover(false)}
      >
        <span className="mic-fab-face">
          <MicIcon active={active} />
        </span>
      </button>

      <style>{`
        html, body, #root {
          margin: 0 !important;
          padding: 0 !important;
          width: ${SIZE}px !important;
          height: ${SIZE}px !important;
          background: transparent !important;
          overflow: hidden !important;
          user-select: none;
          -webkit-user-select: none;
        }
        .mic-root {
          box-sizing: border-box;
          width: ${SIZE}px;
          height: ${SIZE}px;
          margin: 0;
          padding: 0;
          background: transparent !important;
        }
        .mic-fab {
          position: relative;
          width: ${SIZE}px;
          height: ${SIZE}px;
          border: 0;
          padding: 0;
          border-radius: 999px;
          cursor: grab;
          color: #f4f4f5;
          background: transparent;
          outline: none;
          -webkit-app-region: no-drag;
          transition: transform 160ms ease;
        }
        .mic-fab:active {
          cursor: grabbing;
          transform: scale(0.96);
        }
        .mic-fab-face {
          position: absolute;
          inset: 0;
          display: grid;
          place-items: center;
          border-radius: inherit;
          border: 1px solid rgba(255, 255, 255, 0.14);
          background:
            linear-gradient(160deg, rgba(255, 255, 255, 0.1), transparent 42%),
            linear-gradient(145deg, #1c1c20 0%, #121214 100%);
          box-shadow:
            inset 0 1px 0 rgba(255, 255, 255, 0.08),
            0 0 0 calc(2px + var(--mic-ring) * 3px)
              rgba(59, 130, 246, calc(var(--mic-ring) * 0.45));
          transition: background 160ms ease, border-color 160ms ease, box-shadow 160ms ease;
        }
        .mic-fab.is-active .mic-fab-face {
          border-color: rgba(147, 197, 253, 0.45);
          background:
            linear-gradient(160deg, rgba(255, 255, 255, 0.18), transparent 40%),
            linear-gradient(145deg, #3b82f6, #1d4ed8);
          box-shadow:
            inset 0 1px 0 rgba(255, 255, 255, 0.14),
            0 0 0 calc(2px + var(--mic-ring) * 4px)
              rgba(59, 130, 246, calc(0.25 + var(--mic-ring) * 0.35));
        }
        .mic-fab.is-busy .mic-fab-face {
          animation: mic-busy 0.9s ease-in-out infinite;
        }
        @keyframes mic-busy {
          0%, 100% { filter: brightness(1); }
          50% { filter: brightness(1.18); }
        }
        @media (prefers-reduced-motion: reduce) {
          .mic-fab.is-busy .mic-fab-face { animation: none; }
        }
      `}</style>
    </div>
  );
}

ReactDOM.createRoot(document.getElementById("root")!).render(
  <React.StrictMode>
    <MicFab />
  </React.StrictMode>,
);
