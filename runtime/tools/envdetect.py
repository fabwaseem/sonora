"""Stdlib-only environment detection for the Voice Studio launcher.

Imported by ``studio.py`` BEFORE any venv exists, so it must not import
any third-party package.
"""

from __future__ import annotations

import os
import platform
import re
import shutil
import subprocess
from pathlib import Path

CUDA_TAG_TO_INDEX: dict[str, str] = {
    "cu128": "https://download.pytorch.org/whl/cu128",
    "cu126": "https://download.pytorch.org/whl/cu126",
    "cu124": "https://download.pytorch.org/whl/cu124",
    "cu121": "https://download.pytorch.org/whl/cu121",
    "cu118": "https://download.pytorch.org/whl/cu118",
}

# When an NVIDIA GPU is present but the driver header doesn't expose a
# parseable CUDA version (format churn), install a modern CUDA wheel rather
# than silently falling back to CPU.
DEFAULT_CUDA_TAG = "cu124"
DEFAULT_TORCH28_CUDA_TAG = "cu128"
# Blackwell (RTX 50-series, compute capability >= 12.0 / sm_120) has no
# kernels in cu121/cu124 wheels — main-venv torch must be cu128 (torch>=2.7).
BLACKWELL_MIN_CC_MAJOR = 12
DEFAULT_BLACKWELL_CUDA_TAG = "cu128"


def parse_nvidia_smi_cuda_version(text: str) -> str | None:
    """Extract a CUDA version from nvidia-smi output (best-effort).

    Driver header wording has changed over time:
      - classic: ``CUDA Version: 12.4``
      - 610+ / Blackwell: ``CUDA UMD Version: 13.3``
    Also accepts CSV-ish ``cuda_version`` query dumps if present.
    """
    patterns = (
        r"CUDA\s+UMD\s+Version:\s*([0-9]+\.[0-9]+)",
        r"CUDA\s+Version:\s*([0-9]+\.[0-9]+)",
        r"\bcuda_version\b\s*[:=,]?\s*([0-9]+\.[0-9]+)",
    )
    for pat in patterns:
        m = re.search(pat, text, re.IGNORECASE)
        if m:
            return m.group(1)
    return None


def cuda_version_to_tag(version: str | None) -> str | None:
    """Map a CUDA runtime version (e.g. '12.4') to a PyTorch wheel tag.

    For Ada/Ampere (pre-Blackwell) this prefers cu124 so the main venv can
    share a torch 2.6 build with Chatterbox. Blackwell is handled separately
    in ``detect_cuda_tag`` via compute capability — cu124 has no sm_120
    kernels.
    """
    if not version:
        return None
    try:
        major, minor = (int(p) for p in version.split(".")[:2])
    except ValueError:
        return None
    if major >= 13:
        return "cu124"
    if major == 12:
        return "cu124" if minor >= 4 else "cu121"
    if major == 11:
        return "cu118"
    return None


def parse_compute_capability(text: str) -> tuple[int, int] | None:
    """Parse ``major.minor`` from ``nvidia-smi --query-gpu=compute_cap`` output."""
    if not text:
        return None
    # CSV may be "12.0" or "12.0, NVIDIA GeForce …" depending on columns.
    first = text.strip().splitlines()[0].split(",", 1)[0].strip().strip('"')
    m = re.fullmatch(r"([0-9]+)\.([0-9]+)", first)
    if not m:
        return None
    return int(m.group(1)), int(m.group(2))


def detect_compute_capability(runner=None) -> tuple[int, int] | None:
    """Return the first GPU's compute capability, or None if unavailable."""
    run = runner or (
        lambda: _run_nvidia_smi(
            ["--query-gpu=compute_cap", "--format=csv,noheader"]
        )
    )
    return parse_compute_capability(run() or "")


def gpu_name_looks_blackwell(name: str) -> bool:
    """Heuristic: RTX 50-series product names are Blackwell (sm_120)."""
    if not name:
        return False
    if re.search(r"\bblackwell\b", name, re.IGNORECASE):
        return True
    return bool(re.search(r"\bRTX\s*50[0-9]{2}\b", name, re.IGNORECASE))


def is_blackwell_gpu(
    *,
    compute_cap: tuple[int, int] | None = None,
    gpu_names: list[str] | None = None,
) -> bool:
    """True when the GPU needs a cu128 (sm_120-capable) PyTorch build."""
    if compute_cap is not None and compute_cap[0] >= BLACKWELL_MIN_CC_MAJOR:
        return True
    return any(gpu_name_looks_blackwell(n) for n in (gpu_names or []))


def torch_index_url(tag: str | None) -> str | None:
    """Map a wheel tag to a ``--index-url``; None means the default wheel."""
    if tag in (None, "cpu", "mps"):
        return None
    return CUDA_TAG_TO_INDEX.get(tag)


def _well_known_nvidia_smi_paths() -> list[Path]:
    """Locations nvidia-smi often lives when not on PATH (esp. Windows)."""
    paths: list[Path] = []
    system_root = os.environ.get("SystemRoot") or os.environ.get("WINDIR")
    if system_root:
        paths.append(Path(system_root) / "System32" / "nvidia-smi.exe")
    paths.append(Path(r"C:\Program Files\NVIDIA Corporation\NVSMI\nvidia-smi.exe"))
    return paths


def _find_nvidia_smi() -> str | None:
    found = shutil.which("nvidia-smi")
    if found:
        return found
    for path in _well_known_nvidia_smi_paths():
        try:
            if path.is_file():
                return str(path)
        except OSError:
            continue
    return None


def _run_nvidia_smi(args: list[str] | None = None) -> str | None:
    """Run nvidia-smi with optional args; return stdout on success."""
    binary = _find_nvidia_smi()
    if binary is None:
        return None
    cmd = [binary, *(args or [])]
    try:
        out = subprocess.run(cmd, capture_output=True, text=True, timeout=15)
    except (OSError, subprocess.SubprocessError):
        return None
    if out.returncode != 0:
        return None
    text = (out.stdout or "").strip()
    return text or None


def _parse_smi_list(text: str) -> list[str]:
    """Parse ``nvidia-smi -L`` lines: ``GPU 0: Name (UUID: …)``."""
    gpus: list[str] = []
    for m in re.finditer(
        r"^GPU\s+\d+:\s*(.+?)\s*\(UUID:",
        text,
        re.MULTILINE | re.IGNORECASE,
    ):
        name = m.group(1).strip()
        if name:
            gpus.append(name)
    return gpus


def _parse_smi_table_gpus(text: str) -> list[str]:
    """Parse GPU names from the classic / modern tabular nvidia-smi layout."""
    gpus: list[str] = []
    # e.g. "|   0  NVIDIA GeForce RTX 5080      WDDM  |   00000000:01:00.0  On |"
    for m in re.finditer(
        r"\|\s*\d+\s+(NVIDIA\s+[^|]+?)\s{2,}",
        text,
        re.IGNORECASE,
    ):
        name = re.sub(r"\s+", " ", m.group(1)).strip()
        # Trim trailing driver-model tokens that sit in the same cell.
        name = re.sub(
            r"\s+(WDDM|TCC|N/A)\s*$",
            "",
            name,
            flags=re.IGNORECASE,
        ).strip()
        if name:
            gpus.append(name)
    return gpus


def _looks_like_nvidia_smi_ok(text: str) -> bool:
    """True when text is a successful nvidia-smi response (any format)."""
    if not text or not text.strip():
        return False
    if _parse_smi_list(text) or _parse_smi_table_gpus(text):
        return True
    return "NVIDIA-SMI" in text.upper()


def _windows_nvidia_gpus() -> list[str]:
    """List NVIDIA adapters via WMI when nvidia-smi is unavailable."""
    if platform.system() != "Windows":
        return []
    ps = (
        "Get-CimInstance Win32_VideoController "
        "| Select-Object -ExpandProperty Name"
    )
    for shell in (
        ["powershell", "-NoProfile", "-Command", ps],
        ["pwsh", "-NoProfile", "-Command", ps],
    ):
        try:
            out = subprocess.run(
                shell, capture_output=True, text=True, timeout=20
            )
        except (OSError, subprocess.SubprocessError):
            continue
        if out.returncode != 0:
            continue
        names = [
            line.strip()
            for line in (out.stdout or "").splitlines()
            if "NVIDIA" in line.upper()
        ]
        if names:
            return names
    return []


def list_nvidia_gpus(runner=None) -> list[str]:
    """Return NVIDIA GPU product names (may be empty).

    Detection order (presence must NOT depend on parsing a CUDA version):
      1. ``nvidia-smi -L`` (stable across driver generations)
      2. Full ``nvidia-smi`` table parse
      3. Windows WMI ``Win32_VideoController`` (no smi / PATH issues)

    ``runner`` is injectable for tests: ``callable() -> str | None`` returning
    either ``-L`` text or full smi text.
    """
    if runner is not None:
        text = runner()
        if not text:
            return []
        return (
            _parse_smi_list(text)
            or _parse_smi_table_gpus(text)
            or (["NVIDIA GPU"] if _looks_like_nvidia_smi_ok(text) else [])
        )

    text = _run_nvidia_smi(["-L"])
    if text:
        gpus = _parse_smi_list(text)
        if gpus:
            return gpus

    text = _run_nvidia_smi()
    if text:
        gpus = _parse_smi_table_gpus(text)
        if gpus:
            return gpus
        if _looks_like_nvidia_smi_ok(text):
            return ["NVIDIA GPU"]

    return _windows_nvidia_gpus()


def nvidia_gpu_present(runner=None) -> bool:
    """True if at least one NVIDIA GPU is available."""
    return bool(list_nvidia_gpus(runner=runner))


def detect_cuda_version(runner=None) -> str | None:
    """Best-effort CUDA version string from full nvidia-smi output."""
    run = runner or (lambda: _run_nvidia_smi())
    text = run()
    if not text:
        return None
    return parse_nvidia_smi_cuda_version(text)


def _tag_if_gpu(
    *,
    version_to_tag,
    default_tag: str,
    runner=None,
) -> str | None:
    """Shared detect_*_cuda_tag logic: GPU first, version second."""
    if runner is not None:
        text = runner()
        if text is None or not _looks_like_nvidia_smi_ok(text):
            return None
        version = parse_nvidia_smi_cuda_version(text)
        tag = version_to_tag(version)
        if tag:
            return tag
        # GPU is present; header format unknown → modern default, not CPU.
        return default_tag if version is None else None

    if not nvidia_gpu_present():
        return None
    version = detect_cuda_version()
    tag = version_to_tag(version)
    if tag:
        return tag
    return default_tag if version is None else None


def detect_cuda_tag(runner=None, compute_cap_runner=None) -> str | None:
    """Detect the best CUDA wheel tag for the main venv (VibeVoice/Kokoro).

    Returns None only when no NVIDIA GPU is present.

    Blackwell (compute capability >= 12.0 / RTX 50-series) always gets
    ``cu128`` — older cu124 wheels raise ``no kernel image is available for
    execution on the device`` on sm_120. Pre-Blackwell GPUs keep the
    version-based cu124/cu121/cu118 mapping.

    ``runner`` / ``compute_cap_runner`` are injectable for tests.
    """
    if runner is not None:
        text = runner()
        if text is None or not _looks_like_nvidia_smi_ok(text):
            return None
        names = (
            _parse_smi_list(text)
            or _parse_smi_table_gpus(text)
            or []
        )
        cap = (
            detect_compute_capability(runner=compute_cap_runner)
            if compute_cap_runner is not None
            else None
        )
        if is_blackwell_gpu(compute_cap=cap, gpu_names=names):
            return DEFAULT_BLACKWELL_CUDA_TAG
        version = parse_nvidia_smi_cuda_version(text)
        tag = cuda_version_to_tag(version)
        if tag:
            return tag
        return DEFAULT_CUDA_TAG if version is None else None

    if not nvidia_gpu_present():
        return None

    cap = detect_compute_capability(runner=compute_cap_runner)
    names = list_nvidia_gpus()
    if is_blackwell_gpu(compute_cap=cap, gpu_names=names):
        return DEFAULT_BLACKWELL_CUDA_TAG

    version = detect_cuda_version()
    tag = cuda_version_to_tag(version)
    if tag:
        return tag
    return DEFAULT_CUDA_TAG if version is None else None


def cuda_version_to_omnivoice_tag(version: str | None) -> str | None:
    """Map a CUDA runtime version to a torch 2.8 wheel tag for OmniVoice.

    OmniVoice needs torch 2.8, whose CUDA builds are cu126 and cu128 (there is
    no cu124 torch-2.8 wheel). Drivers below CUDA 12.6 fall back to the CPU
    build. This is separate from `cuda_version_to_tag`, which targets the
    torch 2.6 builds used by the main/Chatterbox venvs.
    """
    if not version:
        return None
    try:
        major, minor = (int(p) for p in version.split(".")[:2])
    except ValueError:
        return None
    if major >= 13:
        return "cu128"
    if major == 12:
        if minor >= 8:
            return "cu128"
        if minor >= 6:
            return "cu126"
    return None


def detect_omnivoice_cuda_tag(runner=None) -> str | None:
    """Detect the torch-2.8 CUDA wheel tag for OmniVoice. `runner` is injectable."""
    return _tag_if_gpu(
        version_to_tag=cuda_version_to_omnivoice_tag,
        default_tag=DEFAULT_TORCH28_CUDA_TAG,
        runner=runner,
    )


def cuda_version_to_voxcpm_tag(version: str | None) -> str | None:
    """Map a CUDA runtime version to a torch wheel tag for VoxCPM.

    VoxCPM needs torch>=2.5; we install a torch 2.8 CUDA build whose wheels are
    cu126/cu128 (same as OmniVoice). Drivers below CUDA 12.6 fall back to CPU.
    """
    return cuda_version_to_omnivoice_tag(version)


def detect_voxcpm_cuda_tag(runner=None) -> str | None:
    """Detect the torch CUDA wheel tag for VoxCPM. `runner` is injectable."""
    return _tag_if_gpu(
        version_to_tag=cuda_version_to_voxcpm_tag,
        default_tag=DEFAULT_TORCH28_CUDA_TAG,
        runner=runner,
    )


def cuda_version_to_qwen_tag(version: str | None) -> str | None:
    """Map a CUDA runtime version to a torch wheel tag for Qwen3-TTS.

    qwen-tts needs a modern torch (transformers==4.57.3); we install a torch
    2.8 CUDA build (cu126/cu128, same as OmniVoice/VoxCPM). Below 12.6 → CPU.
    """
    return cuda_version_to_omnivoice_tag(version)


def detect_qwen_cuda_tag(runner=None) -> str | None:
    """Detect the torch CUDA wheel tag for Qwen. `runner` is injectable."""
    return _tag_if_gpu(
        version_to_tag=cuda_version_to_qwen_tag,
        default_tag=DEFAULT_TORCH28_CUDA_TAG,
        runner=runner,
    )
