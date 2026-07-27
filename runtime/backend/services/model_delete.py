"""Delete an engine's model weights from the local HF cache, with progress.

Runs deletion on a daemon thread (large dirs take a moment). State machine:
idle -> deleting -> deleted | error. The engine is unloaded and any in-flight
download for the same model is cancelled first so Windows can release
``.incomplete`` blob locks.
"""

from __future__ import annotations

import threading
import time
from pathlib import Path
from typing import Callable, Optional

from backend.scripts.download_models import MODEL_CATALOG
from backend.core.asr.catalog import asr_download_keys
from backend.core.model_cache import repo_cache_dir, robust_rmtree

#: Every model with weights in the shared HF cache can have them deleted.
DELETABLE: frozenset[str] = frozenset(
    {"vibevoice", "kokoro", "omnivoice", "chatterbox", "voxcpm", "qwen", "xtts"}
) | asr_download_keys()

_MAX_LOG_LINES = 500

RepoDirResolver = Callable[[str], Optional[Path]]
Remover = Callable[[Path], None]


def _default_repo_dir(repo_id: str) -> Optional[Path]:
    """Locate the repo's cache dir even when the snapshot is incomplete."""
    found = repo_cache_dir(repo_id)
    if found is not None:
        return found
    try:
        from huggingface_hub import snapshot_download

        snap = Path(snapshot_download(repo_id, local_files_only=True))
        return snap.parent.parent
    except Exception:  # noqa: BLE001
        return None


class ModelDeleter:
    """Thread-safe, single-flight model-weight deletion with a status snapshot."""

    def __init__(
        self,
        *,
        em=None,
        asr_service=None,
        downloader=None,
        repo_dir_resolver: RepoDirResolver | None = None,
        remover: Remover | None = None,
    ) -> None:
        self._em = em
        self._asr = asr_service
        self._downloader = downloader
        self._resolve = repo_dir_resolver or _default_repo_dir
        self._remove = remover or robust_rmtree
        self._lock = threading.Lock()
        self._engine: str | None = None
        self._state = "idle"
        self._log: list[str] = []
        self._error: str | None = None
        self._thread: threading.Thread | None = None

    def status(self) -> dict:
        with self._lock:
            return {
                "engine": self._engine,
                "state": self._state,
                "log": list(self._log),
                "error": self._error,
            }

    def start(self, engine_name: str) -> dict:
        if engine_name not in DELETABLE:
            raise ValueError(f"{engine_name} weights are not deletable")
        with self._lock:
            if self._state == "deleting":
                if self._engine == engine_name:
                    return {
                        "engine": self._engine,
                        "state": self._state,
                        "log": list(self._log),
                        "error": self._error,
                    }
                raise ValueError(
                    f"a delete for {self._engine} is already in progress"
                )
            self._engine = engine_name
            self._state = "deleting"
            self._log = []
            self._error = None
            self._thread = threading.Thread(
                target=self._run, args=(engine_name,), daemon=True
            )
            self._thread.start()
            return {
                "engine": self._engine,
                "state": self._state,
                "log": [],
                "error": None,
            }

    def _append(self, line: str) -> None:
        with self._lock:
            self._log.append(line)
            if len(self._log) > _MAX_LOG_LINES:
                del self._log[: len(self._log) - _MAX_LOG_LINES]

    def _live_engine(self, engine_name: str):
        asr_engine = getattr(self._asr, "engine", None)
        if asr_engine is not None:
            if getattr(asr_engine, "name", None) == engine_name:
                return asr_engine
            try:
                cat = MODEL_CATALOG.get(engine_name) or {}
                if cat.get("repo_id") and getattr(
                    asr_engine, "_model_id", None
                ) == cat["repo_id"]:
                    return asr_engine
            except Exception:  # noqa: BLE001
                pass
        if self._em is not None:
            try:
                return self._em.get_engine(engine_name)
            except Exception:  # noqa: BLE001
                return None
        return None

    def _stop_download_if_needed(self, engine_name: str) -> None:
        dl = self._downloader
        if dl is None:
            return
        try:
            st = dl.status()
        except Exception:  # noqa: BLE001
            return
        if st.get("state") != "downloading":
            return
        active = st.get("engine")
        # Same key, or same repo (legacy whisper vs whisper-turbo).
        same = active == engine_name
        if not same and active:
            a = (MODEL_CATALOG.get(active) or {}).get("repo_id")
            b = (MODEL_CATALOG.get(engine_name) or {}).get("repo_id")
            same = bool(a and b and a == b)
        if not same:
            return
        self._append(f"Stopping in-progress download for {active}…")
        try:
            dl.cancel()
        except Exception as exc:  # noqa: BLE001
            self._append(f"Cancel warning: {exc}")
        # Wait for the child process / locks to release.
        for _ in range(40):
            try:
                if dl.status().get("state") != "downloading":
                    break
            except Exception:  # noqa: BLE001
                break
            time.sleep(0.15)
        time.sleep(0.35)

    def _run(self, engine_name: str) -> None:
        try:
            cat = MODEL_CATALOG[engine_name]
            repo_id = cat["repo_id"]
            self._stop_download_if_needed(engine_name)

            engine = self._live_engine(engine_name)
            if engine is not None:
                # Always try unload — worker may hold HF snapshot files open
                # even if is_loaded() raced false after a crash.
                try:
                    if engine.is_loaded():
                        self._append(
                            f"Unloading {engine_name} to release file handles…"
                        )
                    engine.unload()
                except Exception as exc:  # noqa: BLE001
                    self._append(f"Unload warning: {exc}")
                time.sleep(0.5)

            # URL packs (Parakeet / Nemotron) live outside the HF hub cache.
            if cat.get("download_kind") == "parakeet":
                from backend.core.asr.parakeet_engine import (
                    delete_model,
                    model_downloaded,
                    model_partial,
                )

                if not model_downloaded(engine_name) and not model_partial(
                    engine_name
                ):
                    self._append("No cached weights found — nothing to delete.")
                else:
                    removed = delete_model(engine_name)
                    if not removed:
                        self._append(
                            "No cached weights found — nothing to delete."
                        )
                    else:
                        for path in removed:
                            self._append(f"Deleted {path}")
                        self._append("Done. Disk space reclaimed.")
            else:
                target = self._resolve(repo_id)
                if target is None:
                    self._append("No cached weights found — nothing to delete.")
                else:
                    self._append(f"Deleting weights at {target} …")
                    self._remove(Path(target))
                    self._append("Done. Disk space reclaimed.")

                # Drop companion caches when a catalog entry lists them.
                for companion in cat.get("companions") or []:
                    c_repo = companion.get("repo_id")
                    if not c_repo:
                        continue
                    c_target = self._resolve(c_repo)
                    if c_target is None:
                        continue
                    self._append(f"Deleting companion cache {c_repo} …")
                    try:
                        self._remove(Path(c_target))
                    except Exception as exc:  # noqa: BLE001
                        self._append(f"Companion delete warning: {exc}")

            with self._lock:
                self._state = "deleted"
        except Exception as exc:  # noqa: BLE001
            with self._lock:
                self._error = str(exc)
                self._log.append(f"[delete error] {exc}")
                self._state = "error"
