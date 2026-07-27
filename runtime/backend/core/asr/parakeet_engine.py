"""NVIDIA Parakeet / Nemotron ASR via sherpa-onnx.

Offline (Parakeet TDT) for batch/dictate; online (Nemotron 560ms) for
streaming partials. Models download from k2-fsa sherpa-onnx releases into
the Sonora cache — no HuggingFace snapshot.
"""

from __future__ import annotations

import logging
import tarfile
import time
import urllib.request
from pathlib import Path
from typing import Any

from . import AsrEngine, AsrRequest, AsrResult


log = logging.getLogger(__name__)

_SAMPLE_RATE = 16000

# OpenWhispr modelRegistry URLs (sherpa-onnx INT8 packs).
PARAKEET_MODELS: dict[str, dict[str, Any]] = {
    "parakeet-tdt": {
        "display_name": "Parakeet TDT 0.6B",
        "description": (
            "NVIDIA Parakeet realtime-class offline ASR via sherpa-onnx. "
            "Faster than Whisper for English/multilingual dictation."
        ),
        "size": "~650 MB",
        "tier": "speed",
        "license": "CC-BY-4.0",
        "model_url": (
            "https://github.com/k2-fsa/sherpa-onnx/releases/download/asr-models/"
            "sherpa-onnx-nemo-parakeet-tdt-0.6b-v3-int8.tar.bz2"
        ),
        "extract_dir": "sherpa-onnx-nemo-parakeet-tdt-0.6b-v3-int8",
        "runtime": "offline",
        "languages": [{"code": "en", "label": "English"}, {"code": "", "label": "Auto"}],
    },
    "nemotron-streaming": {
        "display_name": "Nemotron Streaming EN",
        "description": (
            "NVIDIA Nemotron speech streaming (560ms chunks) via sherpa-onnx. "
            "Best for live dictation partials."
        ),
        "size": "~600 MB",
        "tier": "streaming",
        "license": "CC-BY-4.0",
        "model_url": (
            "https://github.com/k2-fsa/sherpa-onnx/releases/download/asr-models/"
            "sherpa-onnx-nemotron-speech-streaming-en-0.6b-560ms-int8-2026-04-25.tar.bz2"
        ),
        "extract_dir": (
            "sherpa-onnx-nemotron-speech-streaming-en-0.6b-560ms-int8-2026-04-25"
        ),
        "runtime": "online",
        "languages": [{"code": "en", "label": "English"}],
    },
}


def parakeet_models_root() -> Path:
    from ...config import get_settings

    settings = get_settings()
    root = Path(settings.models_dir) / "parakeet-models"
    root.mkdir(parents=True, exist_ok=True)
    return root


def _model_dir(name: str) -> Path:
    spec = PARAKEET_MODELS[name]
    return parakeet_models_root() / str(spec["extract_dir"])


def _required_files(model_dir: Path) -> list[Path]:
    return [
        model_dir / "encoder.int8.onnx",
        model_dir / "decoder.int8.onnx",
        model_dir / "joiner.int8.onnx",
        model_dir / "tokens.txt",
    ]


def _archive_path(name: str) -> Path:
    return parakeet_models_root() / f"{name}.tar.bz2"


def model_downloaded(name: str) -> bool:
    if name not in PARAKEET_MODELS:
        return False
    d = _model_dir(name)
    return all(p.is_file() for p in _required_files(d))


def model_partial(name: str) -> bool:
    """True when a pack is mid-download / mid-extract (not ready to use)."""
    if name not in PARAKEET_MODELS or model_downloaded(name):
        return False
    if _archive_path(name).is_file():
        return True
    d = _model_dir(name)
    if not d.is_dir():
        return False
    return any(p.exists() for p in _required_files(d)) or any(d.iterdir())


def delete_model(name: str) -> list[Path]:
    """Remove extract dir + leftover archive. Returns paths that were removed."""
    if name not in PARAKEET_MODELS:
        raise KeyError(name)
    removed: list[Path] = []
    root = parakeet_models_root()
    targets = [_model_dir(name), _archive_path(name)]
    # Older incomplete names / nested leftovers under extract root.
    for path in targets:
        if not path.exists():
            continue
        if path.is_dir():
            from backend.core.model_cache import robust_rmtree

            robust_rmtree(path)
        else:
            try:
                path.unlink()
            except OSError:
                from backend.core.model_cache import robust_rmtree

                robust_rmtree(path)
        removed.append(path)
    # Drop empty root so UI/cache scans stay clean.
    try:
        if root.is_dir() and not any(root.iterdir()):
            root.rmdir()
    except OSError:
        pass
    return removed


def download_model(
    name: str,
    progress_cb=None,
    *,
    should_cancel=None,
) -> Path:
    """Download + extract a Parakeet/Nemotron pack. Returns model dir.

    ``progress_cb`` may be:
    - ``Callable[[str], None]`` — legacy log-only (kept for callers/tests)
    - ``Callable[..., None]`` accepting kwargs
      ``downloaded`` / ``total`` / ``message`` for live byte progress
    """
    if name not in PARAKEET_MODELS:
        raise KeyError(name)
    if model_downloaded(name):
        return _model_dir(name)

    spec = PARAKEET_MODELS[name]
    url = str(spec["model_url"])
    root = parakeet_models_root()
    root.mkdir(parents=True, exist_ok=True)
    archive = root / f"{name}.tar.bz2"

    def _emit(*, downloaded: int | None = None, total: int | None = None, message: str | None = None) -> None:
        if not progress_cb:
            return
        try:
            progress_cb(downloaded=downloaded, total=total, message=message)
        except TypeError:
            # Legacy string-only callbacks.
            if message:
                progress_cb(message)
            elif downloaded is not None and total and total > 0:
                progress_cb(
                    f"{name}: {downloaded / 1048576:.0f}/{total / 1048576:.0f} MB"
                )

    _emit(message=f"Downloading {name}…")
    log.info("Downloading Parakeet model %s from %s", name, url)

    last_log_mb = [-1]

    def _report(block_num: int, block_size: int, total_size: int) -> None:
        if should_cancel and should_cancel():
            raise InterruptedError("Download cancelled")
        done = int(block_num) * int(block_size)
        total = int(total_size) if total_size and total_size > 0 else None
        if total is not None:
            done = min(total, done)
        _emit(downloaded=done, total=total)
        # Throttle log spam (urlretrieve fires every block).
        mb = done // (16 * 1048576)  # every ~16 MB
        if mb != last_log_mb[0]:
            last_log_mb[0] = mb
            if total:
                _emit(
                    message=(
                        f"{name}: {done / 1048576:.0f}/{total / 1048576:.0f} MB"
                    )
                )

    try:
        urllib.request.urlretrieve(url, archive, reporthook=_report)
    except InterruptedError:
        try:
            archive.unlink(missing_ok=True)
        except OSError:
            pass
        raise

    _emit(message=f"Extracting {name}…")
    with tarfile.open(archive, "r:bz2") as tf:
        tf.extractall(root)
    try:
        archive.unlink(missing_ok=True)
    except OSError:
        pass
    d = _model_dir(name)
    if not model_downloaded(name):
        raise FileNotFoundError(f"Parakeet extract incomplete: {d}")
    _emit(message=f"Ready: {name}")
    return d


class ParakeetEngine(AsrEngine):
    """sherpa-onnx Parakeet (offline) or Nemotron (online streaming)."""

    def __init__(
        self,
        name: str,
        *,
        device_request: str = "auto",
    ) -> None:
        if name not in PARAKEET_MODELS:
            raise KeyError(name)
        spec = PARAKEET_MODELS[name]
        self.name = name
        self.display_name = str(spec["display_name"])
        self.description = str(spec["description"])
        self.license = str(spec.get("license") or "")
        self.model_url = str(spec.get("model_url") or "")
        self._size_label = str(spec.get("size") or "")
        self._tier = str(spec.get("tier") or "")
        self._runtime = str(spec.get("runtime") or "offline")
        self._langs = list(spec.get("languages") or [])
        self._device_request = device_request
        self._recognizer: Any = None

    def sample_rate(self) -> int:
        return _SAMPLE_RATE

    def languages(self) -> list[dict[str, str]]:
        return list(self._langs)

    def downloaded(self) -> bool:
        return model_downloaded(self.name)

    def is_loaded(self) -> bool:
        return self._recognizer is not None

    def _provider_candidates(self) -> list[str]:
        req = (self._device_request or "auto").lower()
        if req == "cpu":
            return ["cpu"]
        if req == "cuda":
            return ["cuda", "cpu"]
        try:
            import torch

            if torch.cuda.is_available():
                return ["cuda", "cpu"]
        except Exception:  # noqa: BLE001
            pass
        return ["cpu"]

    def _build_recognizer(self, sherpa_onnx, d: Path, provider: str):
        """Create offline (Parakeet TDT) or online (Nemotron) recognizer.

        NeMo packs require an explicit ``model_type`` — without it sherpa-onnx
        can abort the process (which surfaces in the UI as "Failed to fetch").
        """
        enc = str(d / "encoder.int8.onnx")
        dec = str(d / "decoder.int8.onnx")
        join = str(d / "joiner.int8.onnx")
        tokens = str(d / "tokens.txt")
        if self._runtime == "online":
            # Nemotron streaming packs use feat_dim=80 (see sherpa-onnx docs).
            return sherpa_onnx.OnlineRecognizer.from_transducer(
                tokens=tokens,
                encoder=enc,
                decoder=dec,
                joiner=join,
                num_threads=2,
                sample_rate=_SAMPLE_RATE,
                feature_dim=80,
                provider=provider,
                decoding_method="greedy_search",
                model_type="nemotron",
            )
        # Official k2-fsa example for parakeet-tdt-0.6b-v3-int8.
        return sherpa_onnx.OfflineRecognizer.from_transducer(
            enc,
            dec,
            join,
            tokens,
            num_threads=2,
            provider=provider,
            decoding_method="greedy_search",
            model_type="nemo_transducer",
        )

    def load(self) -> None:
        if self.is_loaded():
            return
        try:
            import sherpa_onnx
        except ImportError as exc:
            raise RuntimeError(
                "sherpa-onnx is not installed. "
                "Install it into the Sonora backend venv: pip install sherpa-onnx"
            ) from exc
        if not self.downloaded():
            download_model(self.name)
        d = _model_dir(self.name)
        last_err: Exception | None = None
        for provider in self._provider_candidates():
            try:
                self._recognizer = self._build_recognizer(sherpa_onnx, d, provider)
                log.info("Parakeet %s loaded (provider=%s)", self.name, provider)
                return
            except Exception as exc:  # noqa: BLE001
                last_err = exc
                log.warning(
                    "Parakeet %s failed to load with provider=%s: %s",
                    self.name,
                    provider,
                    exc,
                )
                self._recognizer = None
        raise RuntimeError(
            f"Failed to load {self.display_name}: {last_err}"
        ) from last_err

    def unload(self) -> None:
        self._recognizer = None

    def _stream_text(self, stream) -> str:
        """Read recognized text from a sherpa stream.

        Offline Parakeet exposes ``stream.result.text``. Online Nemotron does
        not — text must come from ``recognizer.get_result(stream)``.
        """
        rec = self._recognizer
        if rec is not None and hasattr(rec, "get_result"):
            try:
                got = rec.get_result(stream)
            except Exception:  # noqa: BLE001
                got = None
            if got is not None:
                text = getattr(got, "text", got)
                if text is not None and str(text).strip():
                    return str(text)
        result = getattr(stream, "result", None)
        if result is not None:
            text = getattr(result, "text", result)
            if text is not None:
                return str(text)
        return ""

    def _load_wav(self, path: str):
        import librosa

        return librosa.load(path, sr=_SAMPLE_RATE, mono=True)[0]

    def transcribe(self, req: AsrRequest) -> AsrResult:
        if not self.is_loaded():
            self.load()
        import numpy as np

        wav = np.asarray(self._load_wav(req.audio_path), dtype=np.float32)
        duration = len(wav) / float(_SAMPLE_RATE)
        if req.dictate:
            from .silero_vad import has_speech

            if req.silero_vad and not has_speech(wav):
                return AsrResult(
                    text="",
                    language=(req.language or "en").strip().lower() or "en",
                    duration_sec=duration,
                    inference_ms=0,
                    segments=[],
                )

        t0 = time.perf_counter()
        if self._runtime == "online":
            text = self._online_decode(wav)
        else:
            text = self._offline_decode(wav)
        inference_ms = int((time.perf_counter() - t0) * 1000)
        lang = (req.language or "en").strip().lower() or "en"
        return AsrResult(
            text=(text or "").strip(),
            language=lang,
            duration_sec=duration,
            inference_ms=inference_ms,
            segments=[],
            confidence=None,
            low_confidence=False,
        )

    def _offline_decode(self, wav) -> str:
        stream = self._recognizer.create_stream()
        stream.accept_waveform(_SAMPLE_RATE, wav)
        self._recognizer.decode_stream(stream)
        return self._stream_text(stream)

    def _online_decode(self, wav) -> str:
        stream = self._recognizer.create_stream()
        # Feed ~500ms chunks (OpenWhispr ONLINE_CHUNK).
        chunk = 8000
        for i in range(0, len(wav), chunk):
            stream.accept_waveform(_SAMPLE_RATE, wav[i : i + chunk])
            while self._recognizer.is_ready(stream):
                self._recognizer.decode_stream(stream)
        # End-tail padding ~0.6s silence (Nemotron 560ms design).
        import numpy as np

        pad = np.zeros(int(_SAMPLE_RATE * 0.6), dtype=np.float32)
        stream.accept_waveform(_SAMPLE_RATE, pad)
        stream.input_finished()
        while self._recognizer.is_ready(stream):
            self._recognizer.decode_stream(stream)
        return self._stream_text(stream)

    def transcribe_stream(self, req: AsrRequest):
        """Yield progressive text for online models; offline → single result."""
        if self._runtime != "online":
            yield self.transcribe(req)
            return
        if not self.is_loaded():
            self.load()
        import numpy as np

        wav = np.asarray(self._load_wav(req.audio_path), dtype=np.float32)
        duration = len(wav) / float(_SAMPLE_RATE)
        if req.dictate:
            from .silero_vad import has_speech

            if req.silero_vad and not has_speech(wav):
                yield AsrResult(
                    text="",
                    language=(req.language or "en").strip().lower() or "en",
                    duration_sec=duration,
                    inference_ms=0,
                    segments=[],
                )
                return

        t0 = time.perf_counter()
        stream = self._recognizer.create_stream()
        chunk = 8000
        last = ""
        lang = (req.language or "en").strip().lower() or "en"
        for i in range(0, len(wav), chunk):
            stream.accept_waveform(_SAMPLE_RATE, wav[i : i + chunk])
            while self._recognizer.is_ready(stream):
                self._recognizer.decode_stream(stream)
            text = self._stream_text(stream).strip()
            if text and text != last:
                last = text
                yield AsrResult(
                    text=text,
                    language=lang,
                    duration_sec=duration,
                    inference_ms=int((time.perf_counter() - t0) * 1000),
                    segments=[],
                )
        pad = np.zeros(int(_SAMPLE_RATE * 0.6), dtype=np.float32)
        stream.accept_waveform(_SAMPLE_RATE, pad)
        stream.input_finished()
        while self._recognizer.is_ready(stream):
            self._recognizer.decode_stream(stream)
        text = self._stream_text(stream).strip()
        yield AsrResult(
            text=text,
            language=lang,
            duration_sec=duration,
            inference_ms=int((time.perf_counter() - t0) * 1000),
            segments=[],
        )
