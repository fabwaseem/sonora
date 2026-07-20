"""Tests for protected-build worker launch helpers."""

from __future__ import annotations

from pathlib import Path

from backend.core.worker_launch import worker_argv, worker_present


def test_worker_present_py(tmp_path: Path) -> None:
    script = tmp_path / "qwen_worker.py"
    script.write_text("# stub\n", encoding="utf-8")
    assert worker_present(script) is True


def test_worker_present_pyd(tmp_path: Path) -> None:
    script = tmp_path / "qwen_worker.py"
    (tmp_path / "qwen_worker.cp312-win_amd64.pyd").write_bytes(b"x")
    assert worker_present(script) is True
    assert worker_present(tmp_path / "missing.py") is False


def test_worker_argv_prefers_script(tmp_path: Path) -> None:
    py = tmp_path / "python.exe"
    py.write_text("", encoding="utf-8")
    script = tmp_path / "qwen_worker.py"
    script.write_text("def main():\n    return 0\n", encoding="utf-8")
    argv, cwd = worker_argv(py, script)
    assert argv == [str(py), str(script)]
    assert cwd is None


def test_worker_argv_compiled_uses_dash_c(tmp_path: Path) -> None:
    py = tmp_path / "python.exe"
    py.write_text("", encoding="utf-8")
    script = tmp_path / "qwen_worker.py"
    (tmp_path / "qwen_worker.cp312-win_amd64.pyd").write_bytes(b"x")
    argv, cwd = worker_argv(py, script)
    assert argv[0] == str(py)
    assert argv[1] == "-c"
    assert "from qwen_worker import main" in argv[2]
    assert cwd == tmp_path.resolve()
