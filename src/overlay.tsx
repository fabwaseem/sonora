import { listen } from "@tauri-apps/api/event";
import type { DictationStatus } from "@/lib/dictation";

const label = document.getElementById("label")!;
const partial = document.getElementById("partial")!;
const timerEl = document.getElementById("timer")!;
const wave = document.getElementById("wave") as HTMLCanvasElement;
const wctx = wave.getContext("2d")!;

const reduceMotion = matchMedia("(prefers-reduced-motion: reduce)").matches;
const BAR_COUNT = 22;
const levels = new Array(BAR_COUNT).fill(0.1);
let elapsedTimer: number | null = null;
let listenStartedAt = 0;
let raf = 0;
let listening = true;
let micLevel = 0;
let phase = 0;

function ensureCanvas() {
  const dpr = Math.min(window.devicePixelRatio || 1, 2);
  const cssW = 108;
  const cssH = 32;
  if (wave.width !== cssW * dpr || wave.height !== cssH * dpr) {
    wave.width = cssW * dpr;
    wave.height = cssH * dpr;
    wave.style.width = `${cssW}px`;
    wave.style.height = `${cssH}px`;
    wctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  }
  return { W: cssW, H: cssH };
}

function drawBars() {
  const { W, H } = ensureCanvas();
  wctx.clearRect(0, 0, W, H);

  const bw = 3;
  const gap = 2;
  const total = BAR_COUNT * bw + (BAR_COUNT - 1) * gap;
  const x0 = (W - total) / 2;

  const grad = wctx.createLinearGradient(0, 0, W, 0);
  grad.addColorStop(0, "rgba(74, 127, 212, 0.35)");
  grad.addColorStop(0.45, "#4a7fd4");
  grad.addColorStop(1, "rgba(74, 127, 212, 0.4)");
  wctx.fillStyle = grad;

  for (let i = 0; i < BAR_COUNT; i++) {
    const v = Math.min(1, levels[i]!);
    const h = Math.max(4, 4 + v * (H - 10));
    const x = x0 + i * (bw + gap);
    const y = (H - h) / 2;
    wctx.beginPath();
    if (typeof wctx.roundRect === "function") {
      wctx.roundRect(x, y, bw, h, 1.5);
    } else {
      wctx.rect(x, y, bw, h);
    }
    wctx.fill();
  }
}

function tickWave() {
  if (!listening) {
    raf = 0;
    return;
  }
  phase += 0.11;
  const ambient =
    0.08 +
    0.05 * Math.abs(Math.sin(phase)) +
    0.03 * Math.abs(Math.sin(phase * 1.9 + 0.6));
  const sample = Math.max(ambient, 0.1 + micLevel * 0.9);
  levels.push(sample);
  if (levels.length > BAR_COUNT) levels.shift();
  // Gentle decay trail so peaks feel organic.
  for (let i = 0; i < levels.length - 1; i++) {
    levels[i] = Math.max(0.06, levels[i]! * 0.92);
  }
  drawBars();
  raf = requestAnimationFrame(tickWave);
}

function startWave() {
  listening = true;
  if (reduceMotion) {
    drawBars();
    return;
  }
  if (!raf) raf = requestAnimationFrame(tickWave);
}

function stopWave() {
  listening = false;
  if (raf) {
    cancelAnimationFrame(raf);
    raf = 0;
  }
}

function startTimer() {
  listenStartedAt = Date.now();
  stopTimer();
  const tick = () => {
    const s = Math.floor((Date.now() - listenStartedAt) / 1000);
    timerEl.textContent = `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
  };
  tick();
  elapsedTimer = window.setInterval(tick, 250);
}

function stopTimer() {
  if (elapsedTimer != null) {
    window.clearInterval(elapsedTimer);
    elapsedTimer = null;
  }
}

function apply(s: DictationStatus) {
  const uiPhase =
    s.phase === "busy"
      ? "busy"
      : s.phase === "success"
        ? "success"
        : s.phase === "empty"
          ? "empty"
          : s.phase === "error"
            ? "error"
            : "listening";
  document.body.className = uiPhase;

  if (s.phase === "busy") {
    label.textContent = "Transcribing…";
    stopTimer();
    stopWave();
  } else if (s.phase === "success") {
    label.textContent = s.words ? `${s.words} words` : "Done";
    stopTimer();
    stopWave();
  } else if (s.phase === "empty") {
    label.textContent = "No speech detected";
    stopTimer();
    stopWave();
  } else if (s.phase === "error") {
    label.textContent = "Something went wrong";
    stopTimer();
    stopWave();
  } else {
    label.textContent = "Listening…";
    if (!elapsedTimer) startTimer();
    startWave();
  }

  // Prefer live transcript; only show errors when there's nothing else.
  const live =
    s.phase === "listening" || s.phase === "busy" ? s.partial : "";
  let detail = live || s.error || "";
  // Truncate for the bar; full text stays on title (hover) + DevTools.
  if (detail.length > 72) detail = `${detail.slice(0, 70)}…`;
  partial.textContent = detail;
  if (s.error) {
    partial.title = s.error;
    console.error("[dictation overlay]", s.error);
  }

  if (s.phase === "listening") {
    micLevel = Math.min(1, Math.max(0, s.level || 0));
  } else {
    micLevel = 0;
  }
}

drawBars();
startTimer();
startWave();

void listen<DictationStatus>("dictation://status", (e) => {
  apply(e.payload);
});
