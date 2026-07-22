"""Detect whether a model repo's weights are present in the local HF cache.

`snapshot_download(..., local_files_only=True)` returns the snapshot path when
every requested file of the repo's current revision is already cached, and
raises otherwise — so it doubles as a "fully downloaded?" probe with no
network call.

Pass ``allow_patterns`` when only a subset of the Hub repo is required
(e.g. Chatterbox Multilingual vs the full multi-checkpoint dump).
"""

from __future__ import annotations

from pathlib import Path
from typing import Literal, Sequence

CacheState = Literal["missing", "partial", "complete"]


def model_downloaded(
    repo_id: str,
    *,
    allow_patterns: Sequence[str] | None = None,
    ignore_patterns: Sequence[str] | None = None,
) -> bool:
    """True if the required files for `repo_id` are cached locally."""
    return (
        model_cache_state(
            repo_id,
            allow_patterns=allow_patterns,
            ignore_patterns=ignore_patterns,
        )
        == "complete"
    )


def repo_cache_dir(repo_id: str) -> Path | None:
    """HF hub cache folder for `repo_id`, if it exists on disk."""
    try:
        from huggingface_hub.constants import HF_HUB_CACHE

        cand = Path(HF_HUB_CACHE) / f"models--{repo_id.replace('/', '--')}"
        return cand if cand.exists() else None
    except Exception:  # noqa: BLE001
        return None


def model_cache_state(
    repo_id: str,
    *,
    allow_patterns: Sequence[str] | None = None,
    ignore_patterns: Sequence[str] | None = None,
) -> CacheState:
    """Classify local weights: complete, partial (resumeable), or missing."""
    try:
        from huggingface_hub import snapshot_download

        kwargs: dict = {"repo_id": repo_id, "local_files_only": True}
        if allow_patterns:
            kwargs["allow_patterns"] = list(allow_patterns)
        if ignore_patterns:
            kwargs["ignore_patterns"] = list(ignore_patterns)
        snapshot_download(**kwargs)
        return "complete"
    except Exception:  # noqa: BLE001 — not fully cached
        pass

    root = repo_cache_dir(repo_id)
    if root is None:
        return "missing"

    # Any blob / incomplete / snapshot material counts as partial.
    try:
        for path in root.rglob("*"):
            if path.is_file():
                return "partial"
    except OSError:
        return "partial"
    return "missing"


def wipe_repo_cache(repo_id: str) -> bool:
    """Delete the local HF cache tree for `repo_id`. Returns True if removed."""
    root = repo_cache_dir(repo_id)
    if root is None:
        return False
    robust_rmtree(root)
    return not root.exists()


def robust_rmtree(path: Path, *, retries: int = 12, delay: float = 0.4) -> None:
    """Delete a directory tree, retrying locked files (common on Windows).

    Strategy:
      1. ``shutil.rmtree`` with chmod-on-error (handles read-only attrs)
      2. Per-file unlink / rename-aside when a handle is still open
      3. Rename the whole tree to ``.trash-<ts>`` so a fresh download can proceed
    """
    import gc
    import os
    import shutil
    import stat
    import time

    if not path.exists():
        return

    gc.collect()
    last_exc: BaseException | None = None

    def _onerror(func, p, _exc_info):  # noqa: ANN001
        try:
            os.chmod(p, stat.S_IWRITE)
            func(p)
        except OSError:
            pass

    def _unlink_one(p: Path) -> None:
        try:
            if p.is_dir() and not p.is_symlink():
                p.rmdir()
                return
            os.chmod(p, stat.S_IWRITE)
            p.unlink(missing_ok=True)
        except OSError:
            # Still locked — park the file so the parent dir can go away.
            trash = p.with_name(p.name + f".trash-{os.getpid()}-{int(time.time())}")
            os.chmod(p, stat.S_IWRITE)
            p.rename(trash)

    def _force_clear_contents(root: Path) -> None:
        if not root.exists():
            return
        for dirpath, dirnames, filenames in os.walk(root, topdown=False):
            for name in filenames:
                try:
                    _unlink_one(Path(dirpath) / name)
                except OSError:
                    pass
            for name in dirnames:
                d = Path(dirpath) / name
                try:
                    d.rmdir()
                except OSError:
                    pass

    for attempt in range(retries):
        try:
            if not path.exists():
                return
            shutil.rmtree(path, onerror=_onerror)
            if not path.exists():
                return
        except BaseException as exc:  # noqa: BLE001
            last_exc = exc
        try:
            _force_clear_contents(path)
            if path.exists():
                try:
                    path.rmdir()
                except OSError:
                    pass
            if not path.exists():
                return
        except BaseException as exc:  # noqa: BLE001
            last_exc = exc
        time.sleep(delay * (attempt + 1))
        gc.collect()

    # Last resort: rename aside so a fresh download can proceed.
    if path.exists():
        trash = path.with_name(path.name + f".trash-{int(time.time())}")
        try:
            path.rename(trash)
            try:
                shutil.rmtree(trash, onerror=_onerror)
            except OSError:
                pass  # orphan trash dir; free for next boot / next wipe
            return
        except OSError as exc:
            last_exc = exc

    if path.exists() and last_exc is not None:
        hint = ""
        winerr = getattr(last_exc, "winerror", None)
        if winerr in (5, 32) or "Access is denied" in str(last_exc):
            hint = (
                " Another process still has these files open "
                "(stopped download, Explorer preview, or antivirus). "
                "Close it and Retry."
            )
        raise RuntimeError(f"{last_exc}{hint}") from last_exc
