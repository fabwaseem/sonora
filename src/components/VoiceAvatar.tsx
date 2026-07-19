import { useEffect, useState } from "react";
import type { Voice } from "@/lib/backend";
import { cn } from "@/lib/utils";

const FALLBACK_GRADIENTS = [
  "linear-gradient(135deg, #3b82f6, #06b6d4)",
  "linear-gradient(135deg, #6366f1, #3b82f6)",
  "linear-gradient(135deg, #0ea5e9, #22d3ee)",
  "linear-gradient(135deg, #64748b, #3b82f6)",
];

function fallbackGradient(id: string): string {
  let h = 0;
  for (let i = 0; i < id.length; i++) h = (h * 31 + id.charCodeAt(i)) >>> 0;
  return FALLBACK_GRADIENTS[h % FALLBACK_GRADIENTS.length]!;
}

/** Absolute or proxied URL for a voice portrait. */
export function voiceAvatarUrl(
  apiBase: string,
  voice: Pick<Voice, "id" | "has_avatar">,
  cacheBust?: number | string,
): string {
  const root = apiBase.replace(/\/$/, "");
  const base = `${root}/voices/${encodeURIComponent(voice.id)}/avatar`;
  return cacheBust != null ? `${base}?v=${cacheBust}` : base;
}

interface VoiceAvatarProps {
  voice: Pick<Voice, "id" | "name" | "has_avatar">;
  /** Backend client `api` root, e.g. `/api` or `http://127.0.0.1:8880/api`. */
  apiBase: string;
  className?: string;
  size?: number;
  /** Bump after replacing an avatar so the browser reloads the image. */
  cacheBust?: number | string;
}

export function VoiceAvatar({
  voice,
  apiBase,
  className,
  size = 48,
  cacheBust,
}: VoiceAvatarProps) {
  // Prefer server flag; still attempt the URL so a stale client / missing flag
  // does not permanently hide portraits that exist on disk.
  const preferImg = voice.has_avatar !== false;
  const url = voiceAvatarUrl(apiBase, voice, cacheBust);
  const [broken, setBroken] = useState(false);
  const showImg = preferImg && !broken;

  useEffect(() => {
    setBroken(false);
  }, [url, voice.has_avatar]);

  return (
    <span
      className={cn("voice-avatar relative overflow-hidden", className)}
      style={{
        width: size,
        height: size,
        backgroundImage: showImg ? undefined : fallbackGradient(voice.id),
      }}
      aria-hidden
    >
      {showImg ? (
        <img
          key={String(cacheBust ?? "") + voice.id}
          src={url}
          alt=""
          className="h-full w-full object-cover"
          draggable={false}
          onError={() => setBroken(true)}
        />
      ) : null}
    </span>
  );
}
