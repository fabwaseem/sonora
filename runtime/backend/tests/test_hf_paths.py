"""Tests for HuggingFace cache path helpers."""

from __future__ import annotations

import sys
from pathlib import Path

import pytest

REPO_ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(REPO_ROOT))

from backend.core.hf_paths import configure_hf_cache  # noqa: E402


@pytest.mark.skipif(sys.platform != "win32", reason="Windows symlink workaround")
def test_configure_hf_cache_forces_no_symlinks_on_windows(tmp_path, monkeypatch):
    monkeypatch.delenv("HF_HUB_DISABLE_SYMLINKS", raising=False)
    configure_hf_cache(tmp_path)

    assert tmp_path.joinpath("hub").is_dir()
    assert __import__("os").environ.get("HF_HUB_DISABLE_SYMLINKS") == "1"

    from huggingface_hub import file_download as fd

    hub = tmp_path / "hub"
    assert fd.are_symlinks_supported(hub) is False
    # Distinct cache keys must also report False (parallel download race).
    assert fd.are_symlinks_supported(hub / "models--hexgrad--Kokoro-82M") is False
