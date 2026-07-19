/** Player transport prefs (repeat + autoplay). */

export type RepeatMode = "off" | "one" | "all";

const REPEAT_KEY = "vs.player.repeat";
const AUTOPLAY_KEY = "vs.player.autoplay";

export function readRepeatMode(): RepeatMode {
  try {
    const v = localStorage.getItem(REPEAT_KEY);
    if (v === "one" || v === "all" || v === "off") return v;
  } catch {
    /* ignore */
  }
  return "off";
}

export function writeRepeatMode(mode: RepeatMode): void {
  try {
    localStorage.setItem(REPEAT_KEY, mode);
  } catch {
    /* ignore */
  }
}

export function readAutoplayNext(): boolean {
  try {
    return localStorage.getItem(AUTOPLAY_KEY) === "1";
  } catch {
    /* ignore */
  }
  return false;
}

export function writeAutoplayNext(on: boolean): void {
  try {
    localStorage.setItem(AUTOPLAY_KEY, on ? "1" : "0");
  } catch {
    /* ignore */
  }
}

export function cycleRepeatMode(mode: RepeatMode): RepeatMode {
  if (mode === "off") return "one";
  if (mode === "one") return "all";
  return "off";
}

export function repeatModeLabel(mode: RepeatMode): string {
  if (mode === "one") return "Repeat current";
  if (mode === "all") return "Repeat all";
  return "Repeat off";
}
