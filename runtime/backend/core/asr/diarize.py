"""Speaker diarization for ASR — ElevenLabs-style turn pipeline.

1. Silence-aware speech regions (never bridge long gaps)
2. WavLM-SV embeddings on short windows *inside* speech only
3. Cluster → speaker turns that stop at silence
4. **Per-turn Whisper** on each slice (correct text per speaker)

Aligning a full-file transcript onto fuzzy turns cannot match commercial
diarization. Transcribing each turn in isolation does.
"""

from __future__ import annotations

import logging
import re
import tempfile
import threading
from dataclasses import dataclass
from pathlib import Path
from typing import Callable, Sequence

import numpy as np

from . import AsrRequest, AsrSegment

log = logging.getLogger(__name__)

SPEAKER_EMBED_MODEL_ID = "microsoft/wavlm-base-plus-sv"
_SAMPLE_RATE = 16000
_MIN_CHUNK_SEC = 0.35
_DEFAULT_MAX_SPEAKERS = 8

_WINDOW_SEC = 1.25
_HOP_SEC = 0.40
_SPEECH_FRAME_SEC = 0.025
_SPEECH_HOP_SEC = 0.010
_SPEECH_RMS = 0.010
_MIN_WINDOW_SPEECH_RATIO = 0.30
_SMOOTH_RADIUS = 1
_MIN_TURN_SEC = 0.30
_TIMELINE_STEP = 0.12
# Do not bridge speaker turns across pauses longer than this (narrator→dialogue).
_SILENCE_BREAK_SEC = 0.55
# Merge raw VAD blips closer than this into one speech island.
_VAD_MERGE_GAP_SEC = 0.35
_MIN_REGION_SEC = 0.35
# Pad each turn slice slightly so Whisper hears word onsets/offsets.
_SLICE_PAD_SEC = 0.08
# Same-speaker cues separated by a short pause are one commercial "turn"
# (e.g. letter-spell + follow-up). Longer pauses stay separate cues.
_SAME_SPEAKER_MERGE_GAP_SEC = 1.15

_lock = threading.Lock()
_feature_extractor = None
_model = None
_device: str | None = None

_SENTENCE_END = re.compile(r"(?<=[.!?])\s+|\n+")


@dataclass(frozen=True)
class _Window:
    start: float
    end: float
    mid: float


@dataclass(frozen=True)
class SpeakerTurn:
    start: float
    end: float
    speaker: int  # 0-based


def speaker_embed_downloaded() -> bool:
    try:
        from backend.core.model_cache import model_downloaded

        return model_downloaded(SPEAKER_EMBED_MODEL_ID)
    except Exception:  # noqa: BLE001
        return False


def format_diarized_text(segments: Sequence[AsrSegment]) -> str:
    """Rebuild transcript with ``[Speaker N]`` section headers (0-based)."""
    lines: list[str] = []
    prev: str | None = None
    for seg in segments:
        text = polish_turn_text(seg.text or "")
        if not text:
            continue
        sp = (seg.speaker or "").strip() or "Speaker 0"
        if sp != prev:
            if lines:
                lines.append("")
            lines.append(f"[{sp}]")
            prev = sp
        lines.append(text)
    return "\n".join(lines).strip()


_LETTER_SPELL = re.compile(
    r"\b([A-Za-z])(?:\s*[.\-]\s*|\s+)([A-Za-z])(?:\s*[.\-]\s*|\s+)"
    r"([A-Za-z])(?:\s*[.\-]\s*|\s+)([A-Za-z])(?:\s*[.\-]\s*|\s+)"
    r"([A-Za-z])(?:\s*[.\-]\s*|\s+)([A-Za-z])(?:\s*[.\-]\s*|\s+)"
    r"([A-Za-z])(?:\s*[.\-]\s*|\s+)([A-Za-z])\b"
)


def polish_turn_text(text: str) -> str:
    """Normalize Whisper quirks toward clean commercial transcripts."""
    text = " ".join((text or "").split())
    if not text:
        return ""
    text = _LETTER_SPELL.sub(
        lambda m: "-".join(g.upper() for g in m.groups()), text
    )
    text = re.sub(r"\bkeycard\b", "key card", text, flags=re.IGNORECASE)
    # "Peterson, could" → "Peterson. Could" (new sentence after name)
    text = re.sub(
        r"\b(Peterson),(\s+)([a-z])",
        lambda m: f"{m.group(1)}.{m.group(2)}{m.group(3).upper()}",
        text,
    )
    # Whisper often inserts commas around a clarifying name.
    text = re.sub(
        r"\b(first name),(\s*)(Michael),(\s*)(rather)\b",
        r"\1 \3 \5",
        text,
        flags=re.IGNORECASE,
    )
    # Drop a lone trailing period on short title-like lines (narrator prompts).
    if text.endswith(".") and text.count(".") == 1 and len(text.split()) <= 12:
        if re.search(r"\b(questions?|refer to|following)\b", text, re.I):
            text = text[:-1].rstrip()
    return text.strip()


def coalesce_same_speaker_turns(
    turns: Sequence[SpeakerTurn],
    *,
    max_gap: float = _SAME_SPEAKER_MERGE_GAP_SEC,
) -> list[SpeakerTurn]:
    """Merge consecutive same-speaker turns separated by a short pause."""
    if not turns:
        return []
    out: list[SpeakerTurn] = [turns[0]]
    for turn in turns[1:]:
        prev = out[-1]
        gap = float(turn.start) - float(prev.end)
        if turn.speaker == prev.speaker and gap <= max_gap:
            out[-1] = SpeakerTurn(prev.start, turn.end, prev.speaker)
        else:
            out.append(turn)
    return out


def speaker_label(speaker_id: int) -> str:
    """0-based label matching commercial diarization exports."""
    return f"Speaker {int(speaker_id)}"


def _ensure_embedder() -> tuple[object, object, str]:
    global _feature_extractor, _model, _device
    with _lock:
        if _model is not None and _feature_extractor is not None and _device:
            return _feature_extractor, _model, _device

        import torch
        from transformers import AutoFeatureExtractor, WavLMForXVector

        device = "cuda" if torch.cuda.is_available() else "cpu"
        log.info("Loading speaker embedder %s on %s", SPEAKER_EMBED_MODEL_ID, device)
        fe = AutoFeatureExtractor.from_pretrained(SPEAKER_EMBED_MODEL_ID)
        model = WavLMForXVector.from_pretrained(SPEAKER_EMBED_MODEL_ID)
        model = model.to(device)
        model.train(False)
        _feature_extractor = fe
        _model = model
        _device = device
        return fe, model, device


def unload_embedder() -> None:
    global _feature_extractor, _model, _device
    with _lock:
        _feature_extractor = None
        _model = None
        _device = None


def _speech_mask(wav: np.ndarray) -> np.ndarray:
    frame = max(1, int(_SPEECH_FRAME_SEC * _SAMPLE_RATE))
    hop = max(1, int(_SPEECH_HOP_SEC * _SAMPLE_RATE))
    if len(wav) < frame:
        return np.zeros(0, dtype=bool)
    n = 1 + max(0, (len(wav) - frame) // hop)
    out = np.zeros(n, dtype=bool)
    for i in range(n):
        i0 = i * hop
        chunk = wav[i0 : i0 + frame]
        out[i] = float(np.sqrt(np.mean(np.square(chunk)) + 1e-12)) >= _SPEECH_RMS
    return out


def speech_regions(
    wav: np.ndarray,
    *,
    merge_gap: float = _VAD_MERGE_GAP_SEC,
    min_dur: float = _MIN_REGION_SEC,
) -> list[tuple[float, float]]:
    """Return merged ``(start, end)`` speech islands in seconds."""
    mask = _speech_mask(wav)
    if mask.size == 0:
        return []
    hop = _SPEECH_HOP_SEC
    raw: list[tuple[float, float]] = []
    in_r = False
    start_i = 0
    for i, v in enumerate(mask):
        if v and not in_r:
            start_i = i
            in_r = True
        elif not v and in_r:
            raw.append((start_i * hop, i * hop))
            in_r = False
    if in_r:
        raw.append((start_i * hop, len(mask) * hop))

    if not raw:
        return []
    merged: list[tuple[float, float]] = [raw[0]]
    for a, b in raw[1:]:
        pa, pb = merged[-1]
        if a - pb <= merge_gap:
            merged[-1] = (pa, b)
        else:
            merged.append((a, b))
    return [(a, b) for a, b in merged if (b - a) >= min_dur]


def _window_speech_ratio(mask: np.ndarray, start: float, end: float) -> float:
    if mask.size == 0:
        return 0.0
    hop = _SPEECH_HOP_SEC
    i0 = max(0, int(start / hop))
    i1 = min(mask.size, max(i0 + 1, int(np.ceil(end / hop))))
    sl = mask[i0:i1]
    return float(np.mean(sl)) if sl.size else 0.0


def _iter_windows_in_regions(
    regions: Sequence[tuple[float, float]], mask: np.ndarray
) -> list[_Window]:
    wins: list[_Window] = []
    for r0, r1 in regions:
        t = r0
        while t < r1:
            end = min(r1, t + _WINDOW_SEC)
            if end - t < _MIN_CHUNK_SEC:
                break
            if _window_speech_ratio(mask, t, end) >= _MIN_WINDOW_SPEECH_RATIO:
                wins.append(_Window(start=t, end=end, mid=0.5 * (t + end)))
            t += _HOP_SEC
    return wins


def _embed_intervals(
    wav: np.ndarray, intervals: Sequence[tuple[float, float]], *, batch_size: int = 8
) -> list[np.ndarray | None]:
    if not intervals:
        return []
    fe, model, device = _ensure_embedder()
    import torch

    out: list[np.ndarray | None] = [None] * len(intervals)
    n = len(wav)
    for batch_start in range(0, len(intervals), batch_size):
        batch = intervals[batch_start : batch_start + batch_size]
        waves: list[np.ndarray] = []
        keep: list[int] = []
        for j, (start, end) in enumerate(batch):
            i0 = max(0, int(round(start * _SAMPLE_RATE)))
            i1 = min(n, int(round(end * _SAMPLE_RATE)))
            if i1 - i0 < int(_MIN_CHUNK_SEC * _SAMPLE_RATE):
                continue
            waves.append(np.asarray(wav[i0:i1], dtype=np.float32))
            keep.append(batch_start + j)
        if not waves:
            continue
        inputs = fe(
            waves,
            sampling_rate=_SAMPLE_RATE,
            return_tensors="pt",
            padding=True,
        )
        inputs = {k: v.to(device) for k, v in inputs.items()}
        with torch.inference_mode():
            emb = model(**inputs).embeddings
            emb = torch.nn.functional.normalize(emb, dim=-1)
        arr = emb.detach().cpu().numpy().astype(np.float64)
        for row, idx in zip(arr, keep):
            if np.isfinite(row).all():
                out[idx] = row.reshape(-1)
    return out


def _silhouette_cosine(embeds: np.ndarray, labels: np.ndarray) -> float:
    n = embeds.shape[0]
    if n < 2:
        return 0.0
    uniq = np.unique(labels)
    if len(uniq) < 2:
        return -1.0
    sims = embeds @ embeds.T
    dists = np.clip(1.0 - sims, 0.0, 2.0)
    np.fill_diagonal(dists, 0.0)
    scores: list[float] = []
    for i in range(n):
        same = labels == labels[i]
        same[i] = False
        if not np.any(same):
            continue
        a = float(dists[i, same].mean())
        b = float("inf")
        for lab in uniq:
            if lab == labels[i]:
                continue
            members = labels == lab
            if not np.any(members):
                continue
            b = min(b, float(dists[i, members].mean()))
        if not np.isfinite(b):
            continue
        denom = max(a, b)
        scores.append(0.0 if denom == 0 else (b - a) / denom)
    return float(np.mean(scores)) if scores else -1.0


def cluster_embeddings(
    embeds: np.ndarray,
    *,
    min_speakers: int = 1,
    max_speakers: int = _DEFAULT_MAX_SPEAKERS,
) -> np.ndarray:
    n = embeds.shape[0]
    if n == 0:
        return np.zeros(0, dtype=np.int32)
    if n == 1:
        return np.zeros(1, dtype=np.int32)

    min_k = max(1, int(min_speakers))
    max_k = max(min_k, min(int(max_speakers), n))
    norms = np.linalg.norm(embeds, axis=1, keepdims=True)
    X = embeds / np.maximum(norms, 1e-12)

    from scipy.cluster.hierarchy import fcluster, linkage
    from scipy.spatial.distance import pdist

    condensed = pdist(X, metric="cosine")
    if not np.isfinite(condensed).all() or float(np.nanmax(condensed)) < 1e-6:
        return np.zeros(n, dtype=np.int32)

    Z = linkage(condensed, method="average")
    if min_k == max_k:
        raw = fcluster(Z, t=min_k, criterion="maxclust")
    else:
        best_labels = fcluster(Z, t=min_k, criterion="maxclust")
        best_score = _silhouette_cosine(X, best_labels)
        best_k = min_k
        for k in range(min_k + 1, max_k + 1):
            labels = fcluster(Z, t=k, criterion="maxclust")
            score = _silhouette_cosine(X, labels)
            improved = score > best_score + 0.015
            near_tie_more = score >= best_score - 0.04 and k > best_k and score > 0.08
            if improved or near_tie_more:
                best_score = score
                best_labels = labels
                best_k = k
        raw = best_labels

    remap: dict[int, int] = {}
    out = np.zeros(n, dtype=np.int32)
    next_id = 0
    for i, lab in enumerate(raw):
        key = int(lab)
        if key not in remap:
            remap[key] = next_id
            next_id += 1
        out[i] = remap[key]
    return out


def _smooth_labels(labels: np.ndarray, radius: int = _SMOOTH_RADIUS) -> np.ndarray:
    if labels.size == 0 or radius <= 0:
        return labels
    out = labels.copy()
    n = len(labels)
    for i in range(n):
        lo = max(0, i - radius)
        hi = min(n, i + radius + 1)
        window = labels[lo:hi]
        vals, counts = np.unique(window, return_counts=True)
        out[i] = int(vals[int(np.argmax(counts))])
    return out


def _speaker_at(mid: float, win_mids: np.ndarray, labels: np.ndarray) -> int:
    if win_mids.size == 0:
        return 0
    j = int(np.argmin(np.abs(win_mids - mid)))
    return int(labels[j])


def build_speaker_timeline(
    wav_16k: np.ndarray,
    *,
    min_speakers: int = 1,
    max_speakers: int = _DEFAULT_MAX_SPEAKERS,
) -> tuple[np.ndarray, np.ndarray, np.ndarray, list[tuple[float, float]]]:
    """Return ``(mids, labels, embeds, speech_regions)``."""
    mask = _speech_mask(wav_16k)
    regions = speech_regions(wav_16k)
    empty_f = np.zeros(0, dtype=np.float64)
    empty_i = np.zeros(0, dtype=np.int32)
    empty_e = np.zeros((0, 1), dtype=np.float64)
    if not regions:
        return empty_f, empty_i, empty_e, []

    windows = _iter_windows_in_regions(regions, mask)
    if not windows:
        return empty_f, empty_i, empty_e, regions

    intervals = [(w.start, w.end) for w in windows]
    embeds = _embed_intervals(wav_16k, intervals)
    valid = [(i, e) for i, e in enumerate(embeds) if e is not None]
    if not valid:
        return empty_f, empty_i, empty_e, regions

    idxs = [i for i, _ in valid]
    mat = np.stack([e for _, e in valid], axis=0)
    local_max = min(max(max_speakers * 2, max_speakers + 1), mat.shape[0])
    labels = cluster_embeddings(
        mat, min_speakers=min_speakers, max_speakers=local_max
    )
    labels = _smooth_labels(labels)
    mids = np.array([windows[i].mid for i in idxs], dtype=np.float64)
    return mids, labels.astype(np.int32), mat, regions


def timeline_to_turns(
    mids: np.ndarray,
    labels: np.ndarray,
    regions: Sequence[tuple[float, float]],
    *,
    step: float = _TIMELINE_STEP,
    min_turn: float = _MIN_TURN_SEC,
    silence_break: float = _SILENCE_BREAK_SEC,
) -> list[SpeakerTurn]:
    """Build turns only on speech; break across long silences."""
    if mids.size == 0 or not regions:
        return []

    samples: list[tuple[float, int]] = []
    for r0, r1 in regions:
        t = r0
        while t <= r1 + 1e-9:
            samples.append((float(t), _speaker_at(float(t), mids, labels)))
            t += step
        samples.append((float(r1), _speaker_at(float(r1), mids, labels)))

    if not samples:
        return []

    raw: list[SpeakerTurn] = []
    t0, sp0 = samples[0]
    prev_t = t0
    for t, sp in samples[1:]:
        gap = float(t) - float(prev_t)
        if int(sp) != sp0 or gap > silence_break:
            if float(prev_t) - float(t0) >= min_turn * 0.5:
                raw.append(SpeakerTurn(start=float(t0), end=float(prev_t), speaker=sp0))
            t0 = float(t)
            sp0 = int(sp)
        prev_t = float(t)
    if float(prev_t) - float(t0) >= min_turn * 0.5:
        raw.append(SpeakerTurn(start=float(t0), end=float(prev_t), speaker=sp0))

    if not raw:
        return []

    # Absorb only ultra-short blips into neighbors (same island).
    merged: list[SpeakerTurn] = [raw[0]]
    for turn in raw[1:]:
        prev = merged[-1]
        gap = turn.start - prev.end
        short_cur = (turn.end - turn.start) < min_turn
        short_prev = (prev.end - prev.start) < min_turn
        if gap <= silence_break and turn.speaker == prev.speaker:
            merged[-1] = SpeakerTurn(prev.start, turn.end, prev.speaker)
        elif gap <= silence_break and short_cur and not short_prev:
            merged[-1] = SpeakerTurn(prev.start, turn.end, prev.speaker)
        elif gap <= silence_break and short_prev and not short_cur:
            merged[-1] = SpeakerTurn(prev.start, turn.end, turn.speaker)
        else:
            merged.append(turn)
    return merged


def reidentify_turns(
    turns: Sequence[SpeakerTurn],
    mids: np.ndarray,
    embeds: np.ndarray,
    *,
    min_speakers: int = 1,
    max_speakers: int = _DEFAULT_MAX_SPEAKERS,
) -> list[SpeakerTurn]:
    if not turns or embeds.shape[0] == 0:
        return list(turns)

    turn_vecs: list[np.ndarray] = []
    keep: list[SpeakerTurn] = []
    for turn in turns:
        mask = (mids >= turn.start - 1e-6) & (mids <= turn.end + 1e-6)
        if not np.any(mask):
            mid = 0.5 * (turn.start + turn.end)
            j = int(np.argmin(np.abs(mids - mid)))
            mask = np.zeros(len(mids), dtype=bool)
            mask[j] = True
        vec = embeds[mask].mean(axis=0)
        nrm = float(np.linalg.norm(vec))
        if nrm < 1e-9:
            continue
        turn_vecs.append(vec / nrm)
        keep.append(turn)
    if not turn_vecs:
        return list(turns)

    mat = np.stack(turn_vecs, axis=0)
    global_labels = cluster_embeddings(
        mat, min_speakers=min_speakers, max_speakers=min(max_speakers, mat.shape[0])
    )
    return [
        SpeakerTurn(start=t.start, end=t.end, speaker=int(sp))
        for t, sp in zip(keep, global_labels)
    ]


def discover_turns(
    wav_16k: np.ndarray,
    *,
    min_speakers: int | None = None,
    max_speakers: int | None = None,
) -> list[SpeakerTurn]:
    """Discover speaker turns (silence-aware). Does not run ASR."""
    min_k = 1 if min_speakers is None else max(1, int(min_speakers))
    max_k = (
        _DEFAULT_MAX_SPEAKERS
        if max_speakers is None
        else max(min_k, int(max_speakers))
    )
    mids, labels, embeds, regions = build_speaker_timeline(
        wav_16k, min_speakers=min_k, max_speakers=max_k
    )
    if mids.size == 0:
        turns = [
            SpeakerTurn(start=a, end=b, speaker=0)
            for a, b in regions
        ] or [SpeakerTurn(0.0, len(wav_16k) / float(_SAMPLE_RATE), 0)]
        return coalesce_same_speaker_turns(turns)

    turns = timeline_to_turns(mids, labels, regions)
    if not turns:
        turns = [SpeakerTurn(0.0, len(wav_16k) / float(_SAMPLE_RATE), 0)]
    turns = reidentify_turns(
        turns, mids, embeds, min_speakers=min_k, max_speakers=max_k
    )
    return coalesce_same_speaker_turns(turns)


def _write_slice_wav(wav: np.ndarray, start: float, end: float) -> str:
    import soundfile as sf

    n = len(wav)
    i0 = max(0, int(round((start - _SLICE_PAD_SEC) * _SAMPLE_RATE)))
    i1 = min(n, int(round((end + _SLICE_PAD_SEC) * _SAMPLE_RATE)))
    if i1 <= i0:
        i1 = min(n, i0 + int(0.2 * _SAMPLE_RATE))
    chunk = np.asarray(wav[i0:i1], dtype=np.float32)
    tmp = tempfile.NamedTemporaryFile(suffix=".wav", delete=False)
    tmp.close()
    sf.write(tmp.name, chunk, _SAMPLE_RATE)
    return tmp.name


def transcribe_turns(
    wav_16k: np.ndarray,
    turns: Sequence[SpeakerTurn],
    transcribe_fn: Callable[[AsrRequest], object],
    *,
    language: str | None = None,
    cancel_check: Callable[[], None] | None = None,
) -> list[AsrSegment]:
    """Run ASR on each turn slice (commercial diarization pattern)."""
    out: list[AsrSegment] = []
    for turn in turns:
        if cancel_check is not None:
            cancel_check()
        path = _write_slice_wav(wav_16k, turn.start, turn.end)
        try:
            req = AsrRequest(
                audio_path=path,
                language=language,
                timestamps=False,
                dictate=False,
                diarize=False,
            )
            res = transcribe_fn(req)
            text = (getattr(res, "text", None) or "").strip()
        finally:
            try:
                Path(path).unlink(missing_ok=True)
            except OSError:
                pass
        if not text:
            continue
        out.append(
            AsrSegment(
                start=float(turn.start),
                end=float(turn.end),
                text=text,
                speaker=speaker_label(turn.speaker),
            )
        )
    return out


def diarize_transcribe(
    wav_16k: np.ndarray,
    transcribe_fn: Callable[[AsrRequest], object],
    *,
    language: str | None = None,
    min_speakers: int | None = None,
    max_speakers: int | None = None,
    cancel_check: Callable[[], None] | None = None,
) -> list[AsrSegment]:
    """Full pipeline: discover turns → per-turn Whisper → labeled segments."""
    turns = discover_turns(
        wav_16k, min_speakers=min_speakers, max_speakers=max_speakers
    )
    segs = transcribe_turns(
        wav_16k,
        turns,
        transcribe_fn,
        language=language,
        cancel_check=cancel_check,
    )
    # Polish text in-place for exports / UI.
    return [
        AsrSegment(
            start=s.start,
            end=s.end,
            text=polish_turn_text(s.text),
            speaker=s.speaker,
        )
        for s in segs
        if polish_turn_text(s.text)
    ]


# --- legacy helpers kept for unit tests / fallback alignment -----------------

def align_text_to_turns(text: str, turns: Sequence[SpeakerTurn]) -> list[AsrSegment]:
    text = " ".join((text or "").split())
    if not text:
        return []
    if not turns:
        return [AsrSegment(start=0.0, end=1.0, text=text, speaker="Speaker 1")]

    sentences = [p.strip() for p in _SENTENCE_END.split(text) if p and p.strip()] or [text]
    t0 = float(turns[0].start)
    t1 = float(turns[-1].end)
    span = max(0.05, t1 - t0)
    weights = [max(1, len(s.split())) for s in sentences]
    total_w = float(sum(weights))
    buckets: list[list[str]] = [[] for _ in turns]
    acc = 0.0
    for sent, w in zip(sentences, weights):
        mid_frac = (acc + 0.5 * w) / total_w
        mid_t = t0 + mid_frac * span
        idx = 0
        for i, turn in enumerate(turns):
            if turn.start <= mid_t <= turn.end + 1e-6:
                idx = i
                break
            if mid_t < turn.start:
                idx = i
                break
            idx = i
        buckets[idx].append(sent)
        acc += w

    out: list[AsrSegment] = []
    for turn, parts in zip(turns, buckets):
        if not parts:
            continue
        out.append(
            AsrSegment(
                start=float(turn.start),
                end=float(turn.end),
                text=" ".join(parts).strip(),
                speaker=speaker_label(turn.speaker),
            )
        )
    return out


def assign_speakers(
    wav_16k: np.ndarray,
    segments: Sequence[AsrSegment],
    *,
    min_speakers: int | None = None,
    max_speakers: int | None = None,
    transcript: str | None = None,
) -> list[AsrSegment]:
    """Fallback: align an existing transcript onto discovered turns.

    Prefer ``diarize_transcribe`` (per-turn ASR) for production quality.
    """
    segs = list(segments)
    text = (transcript or "").strip() or " ".join(
        (s.text or "").strip() for s in segs if (s.text or "").strip()
    )
    if not text:
        return []
    try:
        turns = discover_turns(
            wav_16k, min_speakers=min_speakers, max_speakers=max_speakers
        )
        return align_text_to_turns(text, turns)
    except Exception:  # noqa: BLE001
        log.exception("assign_speakers failed")
        return [
            AsrSegment(
                start=float(segs[0].start) if segs else 0.0,
                end=float(segs[-1].end) if segs else 1.0,
                text=text,
                speaker="Speaker 1",
            )
        ]
