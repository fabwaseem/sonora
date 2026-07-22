"""XTTS engine — ISOLATED-ENV PROXY.

Runs the community `coqui-tts` fork inside `backend/venv-xtts` (transformers/
torch pins conflict with the main Sonora venv). Default weights are
`suhaibrashid17/XTTS-v2-Urdu-FT` — multilingual XTTS-v2 with native Urdu.

XTTS is clone-only: every synth needs a reference WAV + language id.
"""

from __future__ import annotations

import collections
import json
import logging
import os
import subprocess
import tempfile
import threading
from pathlib import Path
from typing import Any

from ..worker_launch import worker_argv, worker_present
from . import Engine, EngineResult, EngineSynthRequest
from .language_catalog import (
    XTTS_LANGUAGE_IDS,
    lang_entries,
    normalize_iso,
)

log = logging.getLogger(__name__)

_BACKEND_ROOT = Path(__file__).resolve().parents[2]  # backend/

SUPPORTED_LANGUAGE_IDS: frozenset[str] = frozenset(XTTS_LANGUAGE_IDS)


def _normalize_language_id(value: str | None, default: str = "en") -> str:
    """Coerce a UI language code into an XTTS-compatible id."""
    candidate = normalize_iso(value, default=default)
    if candidate == "auto":
        return default
    if candidate in ("zh", "zh-cn", "zh-hans"):
        return "zh-cn"
    if candidate in SUPPORTED_LANGUAGE_IDS:
        return candidate
    # Soft-accept ur even if catalog drifts — Urdu-FT checkpoints need it.
    if candidate == "ur":
        return "ur"
    log.warning(
        "Unsupported XTTS language_id %r (got %r); falling back to %r.",
        candidate,
        value,
        default,
    )
    return default


def _default_worker_python() -> Path:
    venv = _BACKEND_ROOT / "venv-xtts"
    if os.name == "nt":
        return venv / "Scripts" / "python.exe"
    return venv / "bin" / "python"


def _default_worker_script() -> Path:
    return _BACKEND_ROOT / "xtts_worker.py"


class XttsEngine(Engine):
    """Proxy to an XTTS-v2 worker running in backend/venv-xtts."""

    name = "xtts"
    display_name = "XTTS v2 Urdu-FT"
    license = "MIT (Urdu-FT) / CPML if using stock coqui/XTTS-v2"
    model_url = "https://huggingface.co/suhaibrashid17/XTTS-v2-Urdu-FT"
    description = (
        "XTTS-v2 Urdu fine-tune — multilingual zero-shot cloning with native "
        "Urdu (`ur`), plus the standard XTTS language set. Runs in its own "
        "isolated environment."
    )

    def __init__(
        self,
        model_id: str = "suhaibrashid17/XTTS-v2-Urdu-FT",
        device_request: str = "cuda",
        default_language_id: str = "en",
        worker_python: Path | None = None,
        worker_script: Path | None = None,
    ) -> None:
        self._model_id = model_id
        self._device_request = device_request
        self._default_language_id = _normalize_language_id(default_language_id, "en")
        self._worker_python = Path(worker_python) if worker_python else _default_worker_python()
        self._worker_script = Path(worker_script) if worker_script else _default_worker_script()
        self._proc: subprocess.Popen | None = None
        self._lock = threading.Lock()
        self._load_lock = threading.Lock()
        self._stderr_tail: collections.deque[str] = collections.deque(maxlen=200)
        self._stderr_thread: threading.Thread | None = None
        self._resolved_device: str | None = None

    # -- lifecycle
    def load(self) -> None:
        with self._load_lock:
            if self.is_loaded():
                return
            if not self._worker_python.is_file():
                raise RuntimeError(
                    "XTTS isn't installed in its isolated environment. "
                    "Run `python studio.py install-xtts` (or click Install in the UI)."
                )
            env = dict(os.environ)
            models_dir = _BACKEND_ROOT / "models"
            env["HF_HOME"] = str(models_dir)
            env["HUGGINGFACE_HUB_CACHE"] = str(models_dir / "hub")
            env["TTS_HOME"] = str(models_dir / "tts")
            env["COQUI_TOS_AGREED"] = "1"
            if not worker_present(self._worker_script):
                raise RuntimeError(f"XTTS worker missing at {self._worker_script}")
            argv, cwd = worker_argv(self._worker_python, self._worker_script)
            log.info("Spawning XTTS worker: %s", argv)
            self._proc = subprocess.Popen(
                argv,
                stdin=subprocess.PIPE,
                stdout=subprocess.PIPE,
                stderr=subprocess.PIPE,
                text=True,
                env=env,
                cwd=str(cwd) if cwd else None,
            )
            self._start_stderr_drain()
            resp = self._exchange(
                {
                    "op": "load",
                    "device": self._device_request,
                    "model_id": self._model_id,
                }
            )
            if not resp.get("ok"):
                err = resp.get("error", "unknown error")
                self._kill()
                raise RuntimeError(f"XTTS worker failed to load: {err}")
            self._resolved_device = resp.get("device") or self._device_request

    def unload(self) -> None:
        if self._proc is None:
            return
        try:
            if self._proc.poll() is None:
                self._exchange({"op": "shutdown"}, expect_reply=False)
        except Exception:  # noqa: BLE001
            pass
        self._kill()

    def is_loaded(self) -> bool:
        return self._proc is not None and self._proc.poll() is None

    def installed(self) -> bool:
        return self._ready_marker().is_file()

    def _ready_marker(self) -> Path:
        return self._worker_python.parent.parent / ".xtts-ready"

    def downloaded(self) -> bool:
        from backend.scripts.download_models import catalog_filters_for_repo
        from ..model_cache import model_downloaded

        allow, ignore = catalog_filters_for_repo(self._model_id)
        return model_downloaded(
            self._model_id,
            allow_patterns=allow,
            ignore_patterns=ignore,
        )

    def languages(self) -> list[dict[str, str]]:
        return lang_entries(XTTS_LANGUAGE_IDS)

    def engine_info(self) -> dict[str, Any]:
        device = self._resolved_device or self._device_request
        return {
            "model_id": self._model_id,
            "device": device,
            "dtype": "float32",
            "attn_implementation": "default",
        }

    # -- capabilities
    def sample_rate(self) -> int:
        return 24000

    def max_speakers(self) -> int:
        return 1

    def supports_voice_cloning(self) -> bool:
        return True

    def supports_streaming(self) -> bool:
        return False

    def supports_voice_modes(self) -> bool:
        # Clone-only — always needs a reference voice.
        return False

    def default_cfg_scale(self) -> float | None:
        return None

    def available_voices(self) -> list:
        return []

    # -- synthesis
    def _build_synth_msg(self, req: EngineSynthRequest, out_wav: str) -> dict:
        text = (req.text or "").strip()
        if not text:
            raise ValueError("text must be non-empty")
        if not req.reference_audio:
            raise ValueError("XTTS requires a reference voice for cloning.")
        lang = _normalize_language_id(req.language_id, self._default_language_id)
        msg: dict[str, Any] = {
            "op": "synth",
            "text": text,
            "out_wav": out_wav,
            "ref_audio": req.reference_audio,
            "language": lang,
        }
        if req.speed is not None:
            msg["speed"] = float(req.speed)
        return msg

    def synthesize(self, req: EngineSynthRequest) -> EngineResult:
        if not self.is_loaded():
            raise RuntimeError("XTTS worker is not loaded")
        fd, out_wav = tempfile.mkstemp(suffix=".wav", prefix="xtts-")
        os.close(fd)
        try:
            msg = self._build_synth_msg(req, out_wav)
            resp = self._exchange(msg)
            if not resp.get("ok"):
                err = str(resp.get("error") or "unknown error")
                # Prefer a short, UI-safe message (worker already truncates).
                raise RuntimeError(f"XTTS synth failed: {err}")
            wav_bytes = Path(out_wav).read_bytes()
        finally:
            try:
                os.unlink(out_wav)
            except OSError:
                pass
        return EngineResult(
            wav_bytes=wav_bytes,
            sample_rate=int(resp.get("sample_rate", self.sample_rate())),
            duration_sec=float(resp.get("duration_sec", 0.0)),
            inference_ms=int(resp.get("inference_ms", 0)),
        )

    # -- internals
    def _exchange(self, msg: dict, expect_reply: bool = True) -> dict:
        with self._lock:
            if self._proc is None or self._proc.stdin is None or self._proc.stdout is None:
                raise RuntimeError("XTTS worker is not running")
            try:
                self._proc.stdin.write(json.dumps(msg) + "\n")
                self._proc.stdin.flush()
            except (BrokenPipeError, OSError) as exc:
                self._kill()
                raise RuntimeError(f"XTTS worker pipe broke: {exc}") from exc
            if not expect_reply:
                return {"ok": True}
            while True:
                line = self._proc.stdout.readline()
                if not line:
                    if self._stderr_thread is not None:
                        self._stderr_thread.join(timeout=1.0)
                    stderr = self._recent_stderr()
                    self._kill()
                    raise RuntimeError(
                        "XTTS worker closed unexpectedly"
                        + (f": {stderr}" if stderr else "")
                    )
                stripped = line.strip()
                if not stripped:
                    continue
                try:
                    return json.loads(stripped)
                except json.JSONDecodeError:
                    log.debug("xtts worker non-protocol stdout: %s", stripped[:200])
                    continue

    def _start_stderr_drain(self) -> None:
        proc = self._proc
        if proc is None or proc.stderr is None:
            return
        self._stderr_tail.clear()

        def _drain(stream, sink) -> None:
            try:
                for line in stream:
                    sink.append(line.rstrip("\n"))
            except Exception:  # noqa: BLE001
                pass

        thread = threading.Thread(
            target=_drain, args=(proc.stderr, self._stderr_tail), daemon=True
        )
        thread.start()
        self._stderr_thread = thread

    def _recent_stderr(self) -> str:
        return "\n".join(self._stderr_tail).strip()

    def _kill(self) -> None:
        proc, self._proc = self._proc, None
        if proc is None:
            return
        try:
            if proc.poll() is None:
                proc.terminate()
                try:
                    proc.wait(timeout=5)
                except subprocess.TimeoutExpired:
                    proc.kill()
        except Exception:  # noqa: BLE001
            pass
