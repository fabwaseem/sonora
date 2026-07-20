"""Launch TTS subprocess workers as scripts (dev) or compiled modules (release).

Nuitka-compiled extension modules cannot be executed with ``python -m`` /
``runpy``. After a protected build the ``*.py`` sources are gone and only
``*.pyd`` / ``*.so`` remain, so we import ``main`` via ``python -c``.
"""

from __future__ import annotations

from pathlib import Path


def worker_present(script: Path) -> bool:
    """True if a runnable worker exists at *script* (.py) or as a compiled sibling."""
    if script.is_file():
        return True
    parent = script.parent
    stem = script.stem
    return any(parent.glob(f"{stem}*.pyd")) or any(parent.glob(f"{stem}*.so"))


def worker_argv(python: Path, script: Path) -> tuple[list[str], Path | None]:
    """Build argv (+ optional cwd) for spawning a worker.

    Dev / tests: existing ``.py`` → ``[python, script.py]``.
    Protected: compiled extension → ``[python, -c, "from <mod> import main; …"]``
    with ``cwd`` set to the worker directory so the import resolves.
    """
    if script.suffix == ".py" and script.is_file():
        return [str(python), str(script)], None
    mod = script.stem
    code = f"from {mod} import main; raise SystemExit(main())"
    return [str(python), "-c", code], script.parent.resolve()
