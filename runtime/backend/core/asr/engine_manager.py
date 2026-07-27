"""AsrEngineManager: registry of ASR models and the active one.

Mirrors EngineManager for TTS, but speech-to-text only. One model is loaded
at a time (shared GpuGate with TTS). Active choice persists in `.last_asr`.
"""

from __future__ import annotations

import logging
from pathlib import Path
from typing import Any

from . import AsrEngine
from .catalog import ASR_CATALOG, DEFAULT_ASR_ENGINE, normalize_asr_name
from .parakeet_engine import ParakeetEngine
from .whisper_engine import WhisperEngine

log = logging.getLogger(__name__)


class AsrEngineNotFound(KeyError):
    """Raised when an unknown ASR engine name is requested."""


class AsrEngineManager:
    _STATE_FILENAME = ".last_asr"

    def __init__(
        self,
        *,
        device_request: str = "auto",
        state_dir: Path | None = None,
        default_name: str | None = None,
    ) -> None:
        self._device_request = device_request
        self._state_dir = state_dir
        self._engines: dict[str, AsrEngine] = {}
        for name, spec in ASR_CATALOG.items():
            if spec.get("engine_class") == "parakeet":
                self._engines[name] = ParakeetEngine(
                    name=name,
                    device_request=device_request,
                )
                continue
            self._engines[name] = WhisperEngine(
                name=name,
                display_name=str(spec["display_name"]),
                description=str(spec["description"]),
                model_id=str(spec["repo_id"]),
                model_url=str(spec.get("model_url") or ""),
                license=str(spec.get("license") or "MIT"),
                device_request=device_request,
                size_label=str(spec.get("size") or ""),
                tier=str(spec.get("tier") or ""),
                specialized_language=str(spec.get("specialized_language") or "")
                or None,
            )

        preferred = normalize_asr_name(default_name or DEFAULT_ASR_ENGINE)
        saved = self._read_state()
        if saved and saved in self._engines:
            self._active = saved
        elif preferred in self._engines:
            self._active = preferred
        else:
            self._active = DEFAULT_ASR_ENGINE
        log.info("ASR active model: %s", self._active)

    # -- persistence
    def _state_path(self) -> Path | None:
        if self._state_dir is None:
            return None
        return self._state_dir / self._STATE_FILENAME

    def _read_state(self) -> str | None:
        path = self._state_path()
        if path is None or not path.is_file():
            return None
        try:
            raw = path.read_text(encoding="utf-8").strip()
            return normalize_asr_name(raw) if raw else None
        except OSError:
            return None

    def _write_state(self, name: str) -> None:
        path = self._state_path()
        if path is None:
            return
        try:
            path.write_text(name + "\n", encoding="utf-8")
        except OSError as exc:
            log.debug("could not persist .last_asr: %s", exc)

    # -- public
    @property
    def active_name(self) -> str:
        return self._active

    @property
    def active_engine(self) -> AsrEngine:
        return self._engines[self._active]

    def list_names(self) -> list[str]:
        return list(self._engines.keys())

    def get_engine(self, name: str) -> AsrEngine:
        key = normalize_asr_name(name)
        if key not in self._engines:
            raise AsrEngineNotFound(name)
        return self._engines[key]

    def activate(self, name: str) -> AsrEngine:
        key = normalize_asr_name(name)
        if key not in self._engines:
            raise AsrEngineNotFound(name)
        if key == self._active:
            return self.active_engine
        prev = self.active_engine
        if prev.is_loaded():
            log.info("Unloading ASR %s before switching to %s", prev.name, key)
            prev.unload()
        self._active = key
        self._write_state(key)
        log.info("ASR switched to %s", key)
        return self.active_engine

    def ensure_active_loaded(self) -> AsrEngine:
        """Load active Whisper weights if downloaded (startup / dictation warmup)."""
        eng = self.active_engine
        if eng.is_loaded():
            return eng
        if not eng.downloaded():
            log.info("ASR warmup skipped — %s weights not downloaded", eng.name)
            return eng
        log.info("Warming ASR model %s…", eng.name)
        eng.load()
        return eng

    def info(self) -> list[dict[str, Any]]:
        from backend.core.model_cache import model_cache_state
        from backend.scripts.download_models import catalog_filters_for_repo

        out: list[dict[str, Any]] = []
        for name, eng in self._engines.items():
            spec = ASR_CATALOG.get(name, {})
            if spec.get("engine_class") == "parakeet":
                from .parakeet_engine import model_partial

                downloaded = eng.downloaded()
                out.append(
                    {
                        "name": name,
                        "display_name": eng.display_name,
                        "description": eng.description,
                        "license": eng.license,
                        "model_url": eng.model_url,
                        "model_id": name,
                        "loaded": eng.is_loaded(),
                        "downloaded": downloaded,
                        "partial": (not downloaded) and model_partial(name),
                        "active": name == self._active,
                        "size": spec.get("size") or "",
                        "tier": spec.get("tier") or "",
                        "specialized_language": None,
                        "languages": eng.languages(),
                    }
                )
                continue
            repo_id = str(spec.get("repo_id") or getattr(eng, "_model_id", ""))
            allow, ignore = catalog_filters_for_repo(repo_id) if repo_id else (None, None)
            state = (
                model_cache_state(
                    repo_id,
                    allow_patterns=allow,
                    ignore_patterns=ignore,
                )
                if repo_id
                else "missing"
            )
            out.append(
                {
                    "name": name,
                    "display_name": eng.display_name,
                    "description": eng.description,
                    "license": eng.license,
                    "model_url": eng.model_url,
                    "model_id": getattr(eng, "_model_id", name),
                    "loaded": eng.is_loaded(),
                    "downloaded": state == "complete",
                    "partial": state == "partial",
                    "active": name == self._active,
                    "size": spec.get("size") or getattr(eng, "size_label", "") or "",
                    "tier": spec.get("tier") or getattr(eng, "tier", "") or "",
                    "specialized_language": spec.get("specialized_language")
                    or getattr(eng, "_specialized_language", None),
                    "languages": eng.languages(),
                }
            )
        return out
