import { cn } from "@/lib/utils";

/** Soft ambient blobs for the player idle (not-playing) state. */
export function IdleBlobs({ className }: { className?: string }) {
  return (
    <div
      className={cn("idle-blobs pointer-events-none absolute inset-0", className)}
      aria-hidden
    >
      <span className="idle-blob idle-blob-a" />
      <span className="idle-blob idle-blob-b" />
      <span className="idle-blob idle-blob-c" />
      <span className="idle-blob-core" />
    </div>
  );
}
