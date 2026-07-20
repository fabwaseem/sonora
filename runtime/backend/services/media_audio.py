"""Decode audio (and video soundtracks) to 16 kHz mono float32 for ASR.

Audio containers go through librosa. Video containers use ffmpeg to strip the
soundtrack without decoding video frames — much faster on large files.

ffmpeg resolution order:
  1. `ffmpeg` on PATH
  2. bundled binary from `imageio-ffmpeg` (optional dependency)
"""

from __future__ import annotations

import logging
import shutil
import subprocess
import tempfile
import time
from pathlib import Path
from typing import Callable

import numpy as np

from ..core.exceptions import BackendError, TranscriptionCancelled

log = logging.getLogger(__name__)

_SAMPLE_RATE = 16000

#: Pure audio containers — decoded with librosa/soundfile.
AUDIO_EXT = frozenset({".wav", ".mp3", ".flac", ".ogg", ".m4a"})

#: Video (or A/V) containers — soundtrack extracted with ffmpeg.
VIDEO_EXT = frozenset(
    {
        ".mp4",
        ".m4v",
        ".mov",
        ".mkv",
        ".avi",
        ".webm",
        ".mpeg",
        ".mpg",
        ".wmv",
        ".3gp",
        ".ts",
        ".mts",
    }
)

ALLOWED_EXT = AUDIO_EXT | VIDEO_EXT

CancelCheck = Callable[[], None]


def is_video_ext(ext: str) -> bool:
    return ext.lower() in VIDEO_EXT


def resolve_ffmpeg() -> str:
    """Return an ffmpeg executable path or raise a clear 503-style error."""
    found = shutil.which("ffmpeg")
    if found:
        return found
    try:
        import imageio_ffmpeg  # type: ignore

        exe = imageio_ffmpeg.get_ffmpeg_exe()
        if exe and Path(exe).is_file():
            return exe
    except Exception:  # noqa: BLE001
        pass
    raise BackendError(
        "ffmpeg is required to transcribe video. Install ffmpeg and restart "
        "Sonora, or pip-install imageio-ffmpeg into the backend environment.",
        code="ffmpeg_missing",
        http_status=503,
    )


def resolve_ffprobe() -> str | None:
    found = shutil.which("ffprobe")
    if found:
        return found
    # imageio-ffmpeg only ships ffmpeg; derive sibling ffprobe when present.
    try:
        ff = resolve_ffmpeg()
        sibling = Path(ff).with_name(
            "ffprobe.exe" if Path(ff).suffix.lower() == ".exe" else "ffprobe"
        )
        if sibling.is_file():
            return str(sibling)
    except BackendError:
        return None
    return None


def probe_duration_sec(path: Path) -> float | None:
    """Best-effort media duration via ffprobe. None if unavailable."""
    probe = resolve_ffprobe()
    if not probe:
        return None
    try:
        out = subprocess.run(
            [
                probe,
                "-v",
                "error",
                "-show_entries",
                "format=duration",
                "-of",
                "default=noprint_wrappers=1:nokey=1",
                str(path),
            ],
            capture_output=True,
            text=True,
            timeout=60,
            check=False,
        )
        if out.returncode != 0:
            return None
        line = (out.stdout or "").strip().splitlines()
        if not line:
            return None
        val = float(line[0])
        return val if val > 0 and val < 1e7 else None
    except (OSError, ValueError, subprocess.TimeoutExpired):
        return None


def _librosa_mono_16k(path: Path) -> np.ndarray:
    import librosa

    try:
        wav, _ = librosa.load(str(path), sr=_SAMPLE_RATE, mono=True)
    except Exception as exc:  # noqa: BLE001
        raise BackendError(
            f"could not decode audio: {exc}",
            code="audio_invalid",
            http_status=400,
        ) from exc
    if getattr(wav, "size", 0) == 0:
        raise BackendError("audio is empty", code="audio_invalid", http_status=400)
    return np.asarray(wav, dtype=np.float32)


def _run_ffmpeg_extract(
    path: Path,
    out_wav: Path,
    *,
    cancel_check: CancelCheck | None = None,
) -> None:
    ffmpeg = resolve_ffmpeg()
    # -vn: drop video. 16 kHz mono PCM WAV — Whisper's native input shape.
    cmd = [
        ffmpeg,
        "-hide_banner",
        "-loglevel",
        "error",
        "-y",
        "-i",
        str(path),
        "-vn",
        "-ac",
        "1",
        "-ar",
        str(_SAMPLE_RATE),
        "-c:a",
        "pcm_s16le",
        str(out_wav),
    ]
    try:
        proc = subprocess.Popen(
            cmd,
            stdout=subprocess.DEVNULL,
            stderr=subprocess.PIPE,
        )
    except OSError as exc:
        raise BackendError(
            f"failed to start ffmpeg: {exc}",
            code="ffmpeg_missing",
            http_status=503,
        ) from exc

    assert proc.stderr is not None
    try:
        while proc.poll() is None:
            if cancel_check is not None:
                try:
                    cancel_check()
                except TranscriptionCancelled:
                    proc.kill()
                    try:
                        proc.wait(timeout=5)
                    except subprocess.TimeoutExpired:
                        pass
                    raise
            time.sleep(0.05)
        stderr = proc.stderr.read().decode("utf-8", errors="replace").strip()
    finally:
        try:
            proc.stderr.close()
        except OSError:
            pass

    if proc.returncode != 0:
        detail = stderr or f"exit {proc.returncode}"
        raise BackendError(
            f"could not extract audio from video: {detail}",
            code="audio_invalid",
            http_status=400,
        )
    if not out_wav.is_file() or out_wav.stat().st_size < 44:
        raise BackendError(
            "video has no usable audio track",
            code="audio_invalid",
            http_status=400,
        )


def _ffmpeg_mono_16k(
    path: Path,
    *,
    cancel_check: CancelCheck | None = None,
) -> np.ndarray:
    import soundfile as sf

    with tempfile.NamedTemporaryFile(suffix=".wav", delete=False) as tmp:
        tmp_path = Path(tmp.name)
    try:
        _run_ffmpeg_extract(path, tmp_path, cancel_check=cancel_check)
        if cancel_check is not None:
            cancel_check()
        try:
            wav, sr = sf.read(str(tmp_path), dtype="float32", always_2d=False)
        except Exception as exc:  # noqa: BLE001
            raise BackendError(
                f"could not read extracted audio: {exc}",
                code="audio_invalid",
                http_status=400,
            ) from exc
        if getattr(wav, "ndim", 1) > 1:
            wav = np.mean(wav, axis=1)
        wav = np.asarray(wav, dtype=np.float32)
        if wav.size == 0:
            raise BackendError(
                "video has no usable audio track",
                code="audio_invalid",
                http_status=400,
            )
        if sr != _SAMPLE_RATE:
            # Extremely unlikely given -ar 16000; resample as a safety net.
            import librosa

            wav = librosa.resample(wav, orig_sr=sr, target_sr=_SAMPLE_RATE)
        return wav
    finally:
        try:
            tmp_path.unlink(missing_ok=True)
        except OSError:
            pass


def load_mono_16k(
    path: Path,
    *,
    cancel_check: CancelCheck | None = None,
) -> np.ndarray:
    """Load any allowed media file as 16 kHz mono float32 PCM."""
    ext = path.suffix.lower()
    if ext not in ALLOWED_EXT:
        raise BackendError(
            f"unsupported media format '{ext}'; expected one of "
            + ", ".join(sorted(ALLOWED_EXT)),
            code="audio_invalid",
            http_status=400,
        )

    if ext in VIDEO_EXT:
        # Prefer ffmpeg for video containers (skips video decode entirely).
        try:
            return _ffmpeg_mono_16k(path, cancel_check=cancel_check)
        except BackendError as exc:
            # Audio-only .webm (mic recordings) often work via librosa without ffmpeg.
            if ext == ".webm" and exc.code != "ffmpeg_missing":
                log.info("ffmpeg webm extract failed (%s); trying librosa", exc)
                return _librosa_mono_16k(path)
            if ext == ".webm" and exc.code == "ffmpeg_missing":
                return _librosa_mono_16k(path)
            raise

    return _librosa_mono_16k(path)
