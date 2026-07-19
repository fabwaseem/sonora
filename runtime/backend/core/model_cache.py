"""Detect whether a model repo's weights are present in the local HF cache.

`snapshot_download(..., local_files_only=True)` returns the snapshot path when
every requested file of the repo's current revision is already cached, and
raises otherwise — so it doubles as a "fully downloaded?" probe with no
network call.

Pass ``allow_patterns`` when only a subset of the Hub repo is required
(e.g. Chatterbox Multilingual vs the full multi-checkpoint dump).
"""

from __future__ import annotations

from typing import Sequence


def model_downloaded(
    repo_id: str,
    *,
    allow_patterns: Sequence[str] | None = None,
) -> bool:
    """True if the required files for `repo_id` are cached locally."""
    try:
        # Imported lazily so this module is import-safe before the HF cache
        # dir is configured (see backend/core/hf_paths.py).
        from huggingface_hub import snapshot_download

        kwargs: dict = {"repo_id": repo_id, "local_files_only": True}
        if allow_patterns:
            kwargs["allow_patterns"] = list(allow_patterns)
        snapshot_download(**kwargs)
        return True
    except Exception:  # noqa: BLE001 — any failure means "not fully cached"
        return False
