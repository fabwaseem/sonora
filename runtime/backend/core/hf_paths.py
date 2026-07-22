"""Pin HuggingFace Hub cache to a project-local directory.

`huggingface_hub` reads its cache location from the `HF_HOME` env var
(or `HUGGINGFACE_HUB_CACHE` as a direct override). We set it at import
time so that any HF-using library — `transformers`, `kokoro`, etc. —
picks up the right path on first download.

This module MUST be imported before `transformers`, `vibevoice`,
`kokoro`, or anything that calls into `huggingface_hub`.
"""

from __future__ import annotations

import os
from pathlib import Path


def _force_windows_hf_copy_cache(models_path: Path) -> None:
    """Disable HF cache symlinks on Windows.

    huggingface_hub 0.36.x does **not** honor ``HF_HUB_DISABLE_SYMLINKS``
    (that env var landed in newer releases). It probes symlink support per
    cache directory, defaulting the probe result to ``True`` before the
    test finishes. Parallel ``snapshot_download`` workers can therefore
    race past a failed probe and hit ``OSError: [WinError 1314]``.

    Force copy/move mode so setup never requires Developer Mode or admin.
    """
    if os.name != "nt":
        return

    os.environ["HF_HUB_DISABLE_SYMLINKS"] = "1"
    os.environ["HF_HUB_DISABLE_SYMLINKS_WARNING"] = "1"

    try:
        from huggingface_hub import constants
        from huggingface_hub import file_download as fd
    except ImportError:
        return

    # Newer hub: constant is read at import; override if present.
    if hasattr(constants, "HF_HUB_DISABLE_SYMLINKS"):
        constants.HF_HUB_DISABLE_SYMLINKS = True  # type: ignore[attr-defined]

    hub = str((models_path / "hub").resolve())
    Path(hub).mkdir(parents=True, exist_ok=True)
    fd._are_symlinks_supported_in_dir[hub] = False

    def are_symlinks_supported(cache_dir: str | Path | None = None) -> bool:
        key = str(Path(cache_dir or hub).expanduser().resolve())
        fd._are_symlinks_supported_in_dir[key] = False
        return False

    fd.are_symlinks_supported = are_symlinks_supported  # type: ignore[assignment]


def configure_hf_cache(models_dir: Path | str) -> Path:
    """Point HuggingFace Hub at a project-local directory.

    Idempotent: safe to call multiple times. Returns the resolved
    cache directory.
    """
    models_path = Path(models_dir).expanduser().resolve()
    models_path.mkdir(parents=True, exist_ok=True)

    # HF_HOME is the umbrella env var; the Hub uses $HF_HOME/hub/ as its
    # cache root. Setting both HF_HOME and HUGGINGFACE_HUB_CACHE makes
    # sure we cover every library version (some old versions only
    # respect HUGGINGFACE_HUB_CACHE).
    os.environ["HF_HOME"] = str(models_path)
    os.environ["HUGGINGFACE_HUB_CACHE"] = str(models_path / "hub")
    # Note: we intentionally do NOT set TRANSFORMERS_CACHE — that env
    # var is deprecated in transformers 5.x. HF_HOME is the umbrella
    # var that both huggingface_hub and transformers respect.

    # Windows often lacks symlink privilege (needs Developer Mode or admin).
    # Force copy/move cache mode so downloads don't die with WinError 1314.
    os.environ["HF_HUB_DISABLE_SYMLINKS"] = "1"
    os.environ["HF_HUB_DISABLE_SYMLINKS_WARNING"] = "1"
    # Xet CDN can hang mid-download on some Windows setups; prefer HTTP.
    os.environ.setdefault("HF_HUB_DISABLE_XET", "1")
    _force_windows_hf_copy_cache(models_path)

    # Some libraries inspect XDG_CACHE_HOME too. Point it at our
    # project-local cache root so any other XDG-aware tool (datasets,
    # tokenizers) also lands here.
    os.environ["XDG_CACHE_HOME"] = str(models_path)

    # Mirror sites (e.g. hf-mirror.com) — unset any pre-existing
    # redirect that might point at a different host.
    os.environ.pop("HF_ENDPOINT", None)

    return models_path
