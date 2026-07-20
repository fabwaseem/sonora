"""Incomplete HF cache detection and robust delete."""

from __future__ import annotations

from unittest.mock import patch


def test_model_cache_state_missing(tmp_path, monkeypatch):
    from backend.core import model_cache as mc

    monkeypatch.setattr(
        "huggingface_hub.constants.HF_HUB_CACHE",
        str(tmp_path),
        raising=False,
    )

    def boom(**_kwargs):
        raise FileNotFoundError("not cached")

    with patch("huggingface_hub.snapshot_download", side_effect=boom):
        assert mc.model_cache_state("org/missing-model") == "missing"


def test_model_cache_state_partial(tmp_path, monkeypatch):
    from backend.core import model_cache as mc

    monkeypatch.setattr(
        "huggingface_hub.constants.HF_HUB_CACHE",
        str(tmp_path),
        raising=False,
    )
    root = tmp_path / "models--org--partial-model"
    blob = root / "blobs"
    blob.mkdir(parents=True)
    (blob / "abc.incomplete").write_bytes(b"partial")

    def boom(**_kwargs):
        raise FileNotFoundError("incomplete")

    with patch("huggingface_hub.snapshot_download", side_effect=boom):
        assert mc.model_cache_state("org/partial-model") == "partial"
        assert mc.model_downloaded("org/partial-model") is False


def test_model_cache_state_complete(tmp_path, monkeypatch):
    from backend.core import model_cache as mc

    monkeypatch.setattr(
        "huggingface_hub.constants.HF_HUB_CACHE",
        str(tmp_path),
        raising=False,
    )

    with patch("huggingface_hub.snapshot_download", return_value=str(tmp_path / "snap")):
        assert mc.model_cache_state("org/complete-model") == "complete"
        assert mc.model_downloaded("org/complete-model") is True


def test_robust_rmtree_removes_locked_via_rename(tmp_path, monkeypatch):
    from backend.core.model_cache import robust_rmtree

    target = tmp_path / "models--org--x"
    (target / "blobs").mkdir(parents=True)
    locked = target / "blobs" / "f.incomplete"
    locked.write_bytes(b"x")

    calls = {"n": 0}
    real_rmtree = __import__("shutil").rmtree

    def flaky_rmtree(path, onerror=None):  # noqa: ANN001
        calls["n"] += 1
        if calls["n"] < 3:
            raise OSError(32, "file in use")
        real_rmtree(path, onerror=onerror)

    monkeypatch.setattr("shutil.rmtree", flaky_rmtree)
    robust_rmtree(target, retries=5, delay=0.01)
    assert not target.exists()


def test_deleter_cancels_active_download(tmp_path):
    from backend.services.model_delete import ModelDeleter

    cancelled = {"ok": False}

    class FakeDl:
        def __init__(self):
            self._state = "downloading"

        def status(self):
            return {"state": self._state, "engine": "whisper-large-v3"}

        def cancel(self):
            cancelled["ok"] = True
            self._state = "cancelled"
            return {"state": "cancelled"}

    repo = tmp_path / "models--openai--whisper-large-v3"
    repo.mkdir()
    (repo / "blob.incomplete").write_bytes(b"x")

    d = ModelDeleter(
        em=None,
        downloader=FakeDl(),
        repo_dir_resolver=lambda _r: repo,
        remover=lambda p: __import__("shutil").rmtree(p),
    )
    with patch.dict(
        "backend.scripts.download_models.MODEL_CATALOG",
        {
            "whisper-large-v3": {
                "repo_id": "openai/whisper-large-v3",
            }
        },
        clear=False,
    ):
        d.start("whisper-large-v3")
        for _ in range(80):
            st = d.status()
            if st["state"] in ("deleted", "error"):
                break
            __import__("time").sleep(0.05)

    assert cancelled["ok"] is True
    assert d.status()["state"] == "deleted"
    assert not repo.exists()
