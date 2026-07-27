"""Background model-weight downloader with live progress.

Runs `snapshot_download` in a child process so Cancel can terminate it.
Byte progress is polled from the HF blobs directory. One download at a
time (weights are large).

State machine: idle → downloading → done | error | cancelled.
"""

from __future__ import annotations

import multiprocessing as mp
import os
import threading
import time
from collections import deque
from typing import Callable, Deque, Optional, Tuple

from backend.scripts.download_models import MODEL_CATALOG
from backend.core.asr.catalog import asr_download_keys

#: Engines whose weights this downloader can fetch (shared HF cache).
#: Includes isolated-venv engines (omnivoice/voxcpm/qwen/chatterbox) so the UI
#: can pre-fetch with a progress bar before first load. ASR Whisper sizes are
#: included so STT models share the same download UX.
DOWNLOADABLE: frozenset[str] = frozenset(
    {
        "vibevoice",
        "kokoro",
        "chatterbox",
        "omnivoice",
        "voxcpm",
        "qwen",
        "xtts",
        "speaker-embed",
    }
) | asr_download_keys()

_MAX_LOG_LINES = 500
_SPEED_WINDOW = 30  # number of (ts, bytes) samples kept for speed/ETA


class DownloadCancelled(Exception):
    """User cancelled an in-flight weight download."""


# A runner downloads `repo_id`, reporting progress via the given Progress.
Runner = Callable[[str, "Progress"], None]


class Progress:
    """The callback surface a runner uses to report download progress."""

    def __init__(self, downloader: "ModelDownloader") -> None:
        self._d = downloader

    def set_total(self, total: int) -> None:
        self._d._set_total(total)

    def add_bytes(self, n: int, current_file: Optional[str] = None) -> None:
        self._d._add_bytes(n, current_file)

    def log(self, line: str) -> None:
        self._d._log(line)

    def cancelled(self) -> bool:
        return self._d._cancel.is_set()

    def register_process(self, proc: mp.Process | None) -> None:
        self._d._worker_proc = proc


class ModelDownloader:
    """Thread-safe, single-flight model download with a progress snapshot."""

    def __init__(
        self,
        *,
        runner: Runner | None = None,
        clock: Callable[[], float] | None = None,
    ) -> None:
        self._runner: Runner = runner or _default_runner
        self._clock = clock or time.monotonic
        self._lock = threading.Lock()
        self._thread: threading.Thread | None = None
        self._worker_proc: mp.Process | None = None
        self._cancel = threading.Event()
        self._engine: str | None = None
        self._state = "idle"
        self._downloaded = 0
        self._total: int | None = None
        self._current_file: str | None = None
        self._log_lines: list[str] = []
        self._error: str | None = None
        self._returncode: int | None = None
        self._samples: Deque[Tuple[float, int]] = deque(maxlen=_SPEED_WINDOW)

    # -- public API
    def status(self) -> dict:
        with self._lock:
            return self._snapshot_locked()

    def start(self, engine: str, *, force_fresh: bool = False) -> dict:
        if engine not in DOWNLOADABLE:
            raise ValueError(f"{engine} is not downloadable")
        with self._lock:
            if self._state == "downloading":
                if self._engine == engine:
                    return self._snapshot_locked()  # coalesce onto the same job
                raise ValueError(
                    f"a download for {self._engine} is already in progress"
                )
            spec = MODEL_CATALOG[engine]
            repo_id = spec["repo_id"]
            self._engine = engine
            self._state = "downloading"
            self._downloaded = 0
            self._total = None
            self._current_file = None
            self._log_lines = []
            self._error = None
            self._returncode = None
            self._cancel.clear()
            self._samples.clear()
            self._samples.append((self._clock(), 0))
            if spec.get("download_kind") == "parakeet":
                self._thread = threading.Thread(
                    target=self._run_parakeet,
                    args=(engine,),
                    daemon=True,
                )
            else:
                self._thread = threading.Thread(
                    target=self._run,
                    args=(repo_id, force_fresh),
                    daemon=True,
                )
            self._thread.start()
            return self._snapshot_locked()

    def cancel(self) -> dict:
        """Stop the active download (if any). Safe to call when idle."""
        with self._lock:
            if self._state != "downloading":
                return self._snapshot_locked()
            self._cancel.set()
            self._state = "cancelled"
            self._error = "Cancelled"
            self._returncode = -2
            self._log_lines.append("Download cancelled.")
            if len(self._log_lines) > _MAX_LOG_LINES:
                del self._log_lines[: len(self._log_lines) - _MAX_LOG_LINES]
            snap = self._snapshot_locked()
            proc = self._worker_proc
            thread = self._thread
        if proc is not None and proc.is_alive():
            try:
                proc.terminate()
            except Exception:  # noqa: BLE001
                pass
            try:
                proc.join(timeout=8)
            except Exception:  # noqa: BLE001
                pass
            if proc.is_alive():
                try:
                    proc.kill()
                    proc.join(timeout=2)
                except Exception:  # noqa: BLE001
                    pass
        if thread is not None and thread.is_alive():
            thread.join(timeout=3)
        time.sleep(0.25)  # let Windows release .incomplete handles
        return snap

    # -- internals
    def _run_parakeet(self, engine: str) -> None:
        """Download sherpa-onnx Parakeet/Nemotron tarball packs."""
        try:
            from backend.core.asr.parakeet_engine import download_model

            progress = Progress(self)
            last_downloaded = [0]

            def on_progress(
                *,
                downloaded: int | None = None,
                total: int | None = None,
                message: str | None = None,
            ) -> None:
                if message:
                    progress.log(message)
                if total is not None and total > 0:
                    progress.set_total(int(total))
                if downloaded is not None:
                    done = int(downloaded)
                    delta = done - last_downloaded[0]
                    if delta > 0:
                        progress.add_bytes(delta)
                        last_downloaded[0] = done

            download_model(
                engine,
                progress_cb=on_progress,
                should_cancel=progress.cancelled,
            )
        except InterruptedError:
            with self._lock:
                if self._state != "cancelled":
                    self._state = "cancelled"
                    self._error = "Cancelled"
                    self._returncode = -2
                    self._log_lines.append("Download cancelled.")
            return
        except Exception as exc:  # noqa: BLE001
            with self._lock:
                if self._cancel.is_set() or self._state == "cancelled":
                    return
                self._error = str(exc)
                self._log_lines.append(f"[download error] {exc}")
                self._state = "error"
                self._returncode = -1
            return
        with self._lock:
            if self._state == "cancelled" or self._cancel.is_set():
                return
            if self._total is not None:
                self._downloaded = self._total
            self._state = "done"
            self._returncode = 0

    def _run(self, repo_id: str, force_fresh: bool = False) -> None:
        from backend.core.model_cache import wipe_repo_cache

        try:
            if force_fresh:
                self._log("Clearing incomplete download…")
                try:
                    wipe_repo_cache(repo_id)
                except Exception as exc:  # noqa: BLE001
                    self._log(f"Clear warning: {exc}")
            self._runner(repo_id, Progress(self))
        except DownloadCancelled:
            with self._lock:
                if self._state != "cancelled":
                    self._state = "cancelled"
                    self._error = "Cancelled"
                    self._returncode = -2
                    self._log_lines.append("Download cancelled.")
            return
        except Exception as exc:  # noqa: BLE001
            if self._cancel.is_set():
                with self._lock:
                    if self._state != "cancelled":
                        self._state = "cancelled"
                        self._error = "Cancelled"
                        self._returncode = -2
                return
            # Resume failed or corrupt partial — wipe and retry once from scratch.
            if not force_fresh:
                self._log(
                    f"Download failed ({exc}). Clearing incomplete files and retrying…"
                )
                try:
                    wipe_repo_cache(repo_id)
                except Exception as wipe_exc:  # noqa: BLE001
                    self._log(f"Clear failed: {wipe_exc}")
                    with self._lock:
                        self._error = str(exc)
                        self._log_lines.append(f"[download error] {exc}")
                        self._state = "error"
                        self._returncode = -1
                    return
                try:
                    self._runner(repo_id, Progress(self))
                except DownloadCancelled:
                    with self._lock:
                        self._state = "cancelled"
                        self._error = "Cancelled"
                        self._returncode = -2
                        self._log_lines.append("Download cancelled.")
                    return
                except Exception as retry_exc:  # noqa: BLE001
                    with self._lock:
                        if self._cancel.is_set() or self._state == "cancelled":
                            return
                        self._error = str(retry_exc)
                        self._log_lines.append(f"[download error] {retry_exc}")
                        self._state = "error"
                        self._returncode = -1
                    return
            else:
                with self._lock:
                    if self._state == "cancelled" or self._cancel.is_set():
                        return
                    self._error = str(exc)
                    self._log_lines.append(f"[download error] {exc}")
                    self._state = "error"
                    self._returncode = -1
                return
        with self._lock:
            if self._state == "cancelled" or self._cancel.is_set():
                return
            if self._total is not None:
                self._downloaded = self._total
            self._state = "done"
            self._returncode = 0

    def _set_total(self, total: int) -> None:
        with self._lock:
            self._total = int(total) if total and total > 0 else None

    def _add_bytes(self, n: int, current_file: Optional[str]) -> None:
        with self._lock:
            self._downloaded += int(n)
            # HF Hub totals from model_info are best-effort; local blob growth
            # can exceed them (incomplete/*.tmp files, LFS rounding, retries).
            # Raise the denominator so the UI never shows e.g. 2.3 GB / 2.0 GB.
            if self._total is not None and self._downloaded > self._total:
                self._total = self._downloaded
            if current_file:
                self._current_file = current_file
            self._samples.append((self._clock(), self._downloaded))

    def _log(self, line: str) -> None:
        with self._lock:
            self._log_lines.append(line)
            if len(self._log_lines) > _MAX_LOG_LINES:
                del self._log_lines[: len(self._log_lines) - _MAX_LOG_LINES]

    def _speed_bps_locked(self) -> float | None:
        if len(self._samples) < 2:
            return None
        t0, b0 = self._samples[0]
        t1, b1 = self._samples[-1]
        dt = t1 - t0
        if dt <= 0:
            return None
        return max(0.0, (b1 - b0) / dt)

    def _snapshot_locked(self) -> dict:
        speed = self._speed_bps_locked()
        # Keep total >= downloaded for display (same reason as _add_bytes).
        total = self._total
        downloaded = self._downloaded
        if total is not None and downloaded > total:
            total = downloaded
        percent: float | None = None
        if total:
            percent = min(100.0, downloaded * 100.0 / total)
        eta: float | None = None
        if speed and speed > 0 and total:
            eta = max(0, total - downloaded) / speed
        return {
            "engine": self._engine,
            "state": self._state,
            "percent": percent,
            "downloaded_bytes": downloaded,
            "total_bytes": total,
            "speed_bps": speed,
            "eta_sec": eta,
            "current_file": self._current_file,
            "log": list(self._log_lines),
            "error": self._error,
            "returncode": self._returncode,
        }


def _catalog_allow_patterns(repo_id: str) -> list[str] | None:
    from backend.scripts.download_models import catalog_filters_for_repo

    allow, _ignore = catalog_filters_for_repo(repo_id)
    return allow


def _catalog_ignore_patterns(repo_id: str) -> list[str] | None:
    from backend.scripts.download_models import catalog_filters_for_repo

    _allow, ignore = catalog_filters_for_repo(repo_id)
    return ignore


def _matches_patterns(filename: str, patterns: list[str]) -> bool:
    from fnmatch import fnmatch
    from pathlib import Path as _Path

    base = _Path(filename).name
    return any(fnmatch(filename, p) or fnmatch(base, p) for p in patterns)


def _repo_total_bytes(
    repo_id: str,
    allow_patterns: list[str] | None = None,
    ignore_patterns: list[str] | None = None,
) -> int | None:
    """Best-effort total download size for a repo's current revision."""
    try:
        from huggingface_hub import HfApi

        info = HfApi().model_info(repo_id, files_metadata=True, timeout=10)
        total = 0
        for sib in info.siblings or []:
            name = getattr(sib, "rfilename", None) or ""
            if allow_patterns and not _matches_patterns(name, allow_patterns):
                continue
            if ignore_patterns and _matches_patterns(name, ignore_patterns):
                continue
            size = getattr(sib, "size", None)
            if size is None:
                lfs = getattr(sib, "lfs", None)
                size = getattr(lfs, "size", None) if lfs else None
            if size:
                total += int(size)
        return total or None
    except Exception:  # noqa: BLE001
        return None


def _snapshot_worker(
    repo_id: str,
    allow_patterns: list[str] | None,
    ignore_patterns: list[str] | None,
    hf_home: str | None,
    hub_cache: str | None,
    result_q: "mp.Queue[tuple[str, str | None]]",
) -> None:
    """Child-process entry: download weights, put ('ok'|'err', detail) on queue."""
    try:
        if hf_home:
            os.environ["HF_HOME"] = hf_home
        if hub_cache:
            os.environ["HUGGINGFACE_HUB_CACHE"] = hub_cache
        os.environ.setdefault("HF_HUB_DISABLE_SYMLINKS", "1")
        os.environ.setdefault("HF_HUB_DISABLE_SYMLINKS_WARNING", "1")

        from huggingface_hub import snapshot_download

        kwargs: dict = {"repo_id": repo_id}
        if allow_patterns:
            kwargs["allow_patterns"] = allow_patterns
        if ignore_patterns:
            kwargs["ignore_patterns"] = ignore_patterns
        snapshot_download(**kwargs)
        result_q.put(("ok", None))
    except Exception as exc:  # noqa: BLE001
        try:
            result_q.put(("err", f"{type(exc).__name__}: {exc}"))
        except Exception:  # noqa: BLE001
            pass


def _default_runner(repo_id: str, progress: Progress) -> None:
    """Download `repo_id` (+ catalog companions) into the local HF cache."""
    allow_patterns = _catalog_allow_patterns(repo_id)
    ignore_patterns = _catalog_ignore_patterns(repo_id)
    companions: list[dict] = []
    for entry in MODEL_CATALOG.values():
        if entry.get("repo_id") == repo_id:
            companions = list(entry.get("companions") or [])
            break

    total = _repo_total_bytes(repo_id, allow_patterns, ignore_patterns) or 0
    for companion in companions:
        total += (
            _repo_total_bytes(
                companion["repo_id"],
                list(companion["allow_patterns"])
                if companion.get("allow_patterns")
                else None,
                list(companion["ignore_patterns"])
                if companion.get("ignore_patterns")
                else None,
            )
            or 0
        )
    if total:
        progress.set_total(total)
        progress.log(f"Total download size: {total / (1024 * 1024):.0f} MB")
    else:
        progress.log("Total size unknown; reporting bytes downloaded.")

    _download_one_repo(
        repo_id,
        progress,
        allow_patterns=allow_patterns,
        ignore_patterns=ignore_patterns,
    )
    for companion in companions:
        c_repo = companion["repo_id"]
        progress.log(f"Fetching companion {c_repo} …")
        _download_one_repo(
            c_repo,
            progress,
            allow_patterns=list(companion["allow_patterns"])
            if companion.get("allow_patterns")
            else None,
            ignore_patterns=list(companion["ignore_patterns"])
            if companion.get("ignore_patterns")
            else None,
        )


def _download_one_repo(
    repo_id: str,
    progress: Progress,
    *,
    allow_patterns: list[str] | None,
    ignore_patterns: list[str] | None,
) -> None:
    """Download a single Hub repo with live byte progress (spawn child)."""
    from pathlib import Path as _Path

    from huggingface_hub.constants import HF_HUB_CACHE

    progress.log(f"Resolving {repo_id} …")

    blobs_dir = (
        _Path(HF_HUB_CACHE)
        / f"models--{repo_id.replace('/', '--')}"
        / "blobs"
    )

    def _dir_bytes(path: _Path) -> int:
        try:
            return sum(f.stat().st_size for f in path.iterdir() if f.is_file())
        except OSError:
            return 0

    baseline = _dir_bytes(blobs_dir)
    if baseline > 0:
        progress.add_bytes(baseline)

    _polled: list[int] = [0]
    _stop = threading.Event()

    def _poll() -> None:
        while not _stop.is_set():
            _stop.wait(0.5)
            written = _dir_bytes(blobs_dir) - baseline
            delta = written - _polled[0]
            if delta > 0:
                progress.add_bytes(delta)
                _polled[0] = written

    poll_thread = threading.Thread(target=_poll, daemon=True, name="dl-poll")
    poll_thread.start()

    ctx = mp.get_context("spawn")
    result_q: mp.Queue = ctx.Queue()
    proc = ctx.Process(
        target=_snapshot_worker,
        args=(
            repo_id,
            allow_patterns,
            ignore_patterns,
            os.environ.get("HF_HOME"),
            os.environ.get("HUGGINGFACE_HUB_CACHE"),
            result_q,
        ),
        daemon=True,
    )
    progress.register_process(proc)
    proc.start()
    try:
        while proc.is_alive():
            if progress.cancelled():
                proc.terminate()
                proc.join(timeout=8)
                if proc.is_alive():
                    proc.kill()
                    proc.join(timeout=2)
                raise DownloadCancelled()
            time.sleep(0.35)

        status: str | None = None
        detail: str | None = None
        try:
            while not result_q.empty():
                status, detail = result_q.get_nowait()
        except Exception:  # noqa: BLE001
            pass

        if progress.cancelled():
            raise DownloadCancelled()
        if status == "err":
            raise RuntimeError(detail or "download failed")
        if status != "ok" and proc.exitcode not in (0, None):
            raise RuntimeError(f"download process exited with code {proc.exitcode}")
        progress.log(f"Download complete ({repo_id}).")
    finally:
        progress.register_process(None)
        _stop.set()
        poll_thread.join(timeout=2.0)
