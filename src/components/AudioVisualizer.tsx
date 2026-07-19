import { useEffect, useRef } from "react";
import AudioMotionAnalyzer from "audiomotion-analyzer";
import { getAudioContext, type WavPlayer } from "@/lib/audio";

interface AudioVisualizerProps {
  player: WavPlayer;
  active?: boolean;
  className?: string;
}

/**
 * Spectrum visualizer tapped from WavPlayer's master gain
 * (shared AudioContext, speakers stay on the player — connectSpeakers: false).
 */
export function AudioVisualizer({
  player,
  active = true,
  className,
}: AudioVisualizerProps) {
  const hostRef = useRef<HTMLDivElement>(null);
  const motionRef = useRef<AudioMotionAnalyzer | null>(null);

  useEffect(() => {
    const host = hostRef.current;
    if (!host) return;

    const motion = new AudioMotionAnalyzer(host, {
      audioCtx: getAudioContext(),
      connectSpeakers: false,
      mode: 3,
      barSpace: 0.35,
      ledBars: false,
      showPeaks: true,
      showScaleX: false,
      showScaleY: false,
      showBgColor: false,
      overlay: true,
      bgAlpha: 0,
      frequencyScale: "log",
      smoothing: 0.7,
      minFreq: 80,
      maxFreq: 14000,
      reflexRatio: 0.12,
      reflexAlpha: 0.25,
      fillAlpha: 0.55,
      lineWidth: 0,
    });

    motion.registerGradient("voiceStudio", {
      bgColor: "#000000",
      colorStops: [
        { color: "#1d4ed8", pos: 0 },
        { color: "#3b82f6", pos: 0.45 },
        { color: "#93c5fd", pos: 1 },
      ],
    });
    motion.gradient = "voiceStudio";

    try {
      motion.connectInput(player.outputNode);
    } catch {
      /* context mismatch — ignore */
    }

    motionRef.current = motion;

    return () => {
      motionRef.current = null;
      try {
        motion.destroy();
      } catch {
        /* already destroyed */
      }
    };
  }, [player]);

  useEffect(() => {
    const motion = motionRef.current;
    if (!motion) return;
    if (active) motion.start();
    else motion.stop();
  }, [active]);

  return (
    <div
      ref={hostRef}
      className={className}
      aria-hidden
      style={{ width: "100%", height: "100%" }}
    />
  );
}
