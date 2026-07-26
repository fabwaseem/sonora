"""Sonora model downloader.

Pre-fetches selected TTS model weights into the project-local HF cache
(``backend/models/``). Run inside the venv:

    python -m backend.scripts.download_models --models kokoro,chatterbox
"""

from __future__ import annotations

import argparse
from pathlib import Path

_BACKEND_ROOT = Path(__file__).resolve().parent.parent  # backend/

# Transformers Whisper loads safetensors + tokenizer/config only. Hub repos also
# ship pytorch/flax/tf/fp32/onnx duplicates (large-v3 ≈ 25 GB vs ≈ 3 GB needed).
_WHISPER_TRANSFORMERS_ALLOW: list[str] = [
    "config.json",
    "generation_config.json",
    "preprocessor_config.json",
    "tokenizer.json",
    "tokenizer_config.json",
    "special_tokens_map.json",
    "added_tokens.json",
    "normalizer.json",
    "merges.txt",
    "vocab.json",
    "model.safetensors",
]

# Ordered: drives display order in the picker.
# Optional ``allow_patterns`` / ``ignore_patterns`` limit HF snapshot downloads
# to the files the engine actually loads (some Hub repos ship demos/extras).
MODEL_CATALOG: dict[str, dict] = {
    "vibevoice": {
        "repo_id": "vibevoice/VibeVoice-1.5B",
        "size": "~5.4 GB",
        "label": "VibeVoice-1.5B",
        "ignore_patterns": ["figures/**"],
    },
    "kokoro": {
        "repo_id": "hexgrad/Kokoro-82M",
        "size": "~350 MB",
        "label": "Kokoro-82M",
        # Skip demo samples / eval images; keep weights + voice packs.
        "ignore_patterns": ["samples/**", "eval/**"],
    },
    "chatterbox": {
        "repo_id": "ResembleAI/chatterbox",
        # Hub repo is ~14 GB (v1/v2/v3 + English + safetensors duplicates).
        # chatterbox-tts Multilingual only needs these (~3.2 GB). "500M" on
        # their site means parameters, not megabytes.
        "size": "~3.2 GB",
        "label": "Chatterbox Multilingual",
        "allow_patterns": [
            "ve.pt",
            "t3_mtl23ls_v2.safetensors",
            "s3gen.pt",
            "grapheme_mtl_merged_expanded_v1.json",
            "conds.pt",
            "Cangjie5_TC.json",
        ],
    },
    "omnivoice": {
        "repo_id": "k2-fsa/OmniVoice",
        "size": "~3.3 GB",
        "label": "OmniVoice",
    },
    "xtts": {
        # Urdu-FT: multilingual XTTS-v2 + native Urdu (`ur`). ~5.7 GB.
        "repo_id": "suhaibrashid17/XTTS-v2-Urdu-FT",
        "size": "~5.7 GB",
        "label": "XTTS v2 Urdu-FT",
        "allow_patterns": [
            "model.pth",
            "config.json",
            "vocab.json",
            "tokenizer.py",
        ],
        # dvae/mel_stats live on the stock Coqui repo; FT snapshot omits them.
        "companions": [
            {
                "repo_id": "coqui/XTTS-v2",
                "allow_patterns": ["dvae.pth", "mel_stats.pth"],
            }
        ],
    },
    "voxcpm": {
        "repo_id": "openbmb/VoxCPM2",
        "size": "~5 GB",
        "label": "VoxCPM2",
    },
    "qwen": {
        "repo_id": "Qwen/Qwen3-TTS-12Hz-1.7B-CustomVoice",
        "size": "~4.5 GB",
        "label": "Qwen3-TTS CustomVoice",
    },
    # Speech-to-text, not a TTS engine — lives in AsrEngineManager.
    # Listed here so they reuse the shared weight downloader.
    "whisper": {
        "repo_id": "openai/whisper-large-v3-turbo",
        "size": "~1.6 GB",
        "label": "Whisper Turbo (ASR, legacy key)",
        "allow_patterns": list(_WHISPER_TRANSFORMERS_ALLOW),
    },
    "whisper-tiny": {
        "repo_id": "openai/whisper-tiny",
        "size": "~150 MB",
        "label": "Whisper Tiny (ASR)",
        "allow_patterns": list(_WHISPER_TRANSFORMERS_ALLOW),
    },
    "whisper-small": {
        "repo_id": "openai/whisper-small",
        "size": "~1.0 GB",
        "label": "Whisper Small (ASR)",
        "allow_patterns": list(_WHISPER_TRANSFORMERS_ALLOW),
    },
    "whisper-turbo": {
        "repo_id": "openai/whisper-large-v3-turbo",
        "size": "~1.6 GB",
        "label": "Whisper Turbo (ASR)",
        "allow_patterns": list(_WHISPER_TRANSFORMERS_ALLOW),
    },
    "whisper-distil": {
        "repo_id": "distil-whisper/distil-large-v3",
        "size": "~1.5 GB",
        "label": "Distil Whisper (ASR)",
        "allow_patterns": list(_WHISPER_TRANSFORMERS_ALLOW),
    },
    "whisper-large-v3": {
        "repo_id": "openai/whisper-large-v3",
        "size": "~3.0 GB",
        "label": "Whisper Large v3 (ASR)",
        "allow_patterns": list(_WHISPER_TRANSFORMERS_ALLOW),
    },
    "whisper-urdu-turbo": {
        "repo_id": "kingabzpro/whisper-large-v3-turbo-urdu",
        "size": "~1.6 GB",
        "label": "Whisper Urdu Turbo (ASR)",
        "allow_patterns": list(_WHISPER_TRANSFORMERS_ALLOW),
        "ignore_patterns": ["runs/*", "training_args.bin"],
    },
    "whisper-urdu": {
        "repo_id": "kingabzpro/whisper-large-v3-urdu",
        "size": "~3.0 GB",
        "label": "Whisper Urdu Large (ASR)",
        "allow_patterns": list(_WHISPER_TRANSFORMERS_ALLOW),
        "ignore_patterns": ["runs/*", "training_args.bin"],
    },
    # Speaker embeddings for STT diarization (WavLM-SV). Lazy-downloaded on
    # first Speakers run; listed so `download_models` / Downloads UI can prefetch.
    "speaker-embed": {
        "repo_id": "microsoft/wavlm-base-plus-sv",
        "size": "~360 MB",
        "label": "Speaker embeddings (diarization)",
    },
    # Parakeet / Nemotron — URL tarball packs (handled by ModelDownloader URL runner).
    "parakeet-tdt": {
        "repo_id": "local/parakeet-tdt",
        "size": "~650 MB",
        "label": "Parakeet TDT 0.6B (ASR)",
        "download_url": (
            "https://github.com/k2-fsa/sherpa-onnx/releases/download/asr-models/"
            "sherpa-onnx-nemo-parakeet-tdt-0.6b-v3-int8.tar.bz2"
        ),
        "download_kind": "parakeet",
    },
    "nemotron-streaming": {
        "repo_id": "local/nemotron-streaming",
        "size": "~600 MB",
        "label": "Nemotron Streaming EN (ASR)",
        "download_url": (
            "https://github.com/k2-fsa/sherpa-onnx/releases/download/asr-models/"
            "sherpa-onnx-nemotron-speech-streaming-en-0.6b-560ms-int8-2026-04-25.tar.bz2"
        ),
        "download_kind": "parakeet",
    },
}


def catalog_filters_for_repo(repo_id: str) -> tuple[list[str] | None, list[str] | None]:
    """Return (allow_patterns, ignore_patterns) for a Hub repo_id, if configured."""
    for entry in MODEL_CATALOG.values():
        if entry.get("repo_id") == repo_id:
            allow = entry.get("allow_patterns")
            ignore = entry.get("ignore_patterns")
            return (
                list(allow) if allow else None,
                list(ignore) if ignore else None,
            )
    return None, None


def parse_model_selection(value: str) -> list[str]:
    """Parse a comma-separated list of engine keys; validate + de-dupe."""
    keys = [k.strip().lower() for k in value.split(",") if k.strip()]
    unknown = [k for k in keys if k not in MODEL_CATALOG]
    if unknown:
        raise ValueError(
            f"unknown model(s): {', '.join(unknown)}. "
            f"Valid keys: {', '.join(MODEL_CATALOG)}"
        )
    deduped: dict[str, None] = {}
    for k in keys:
        deduped.setdefault(k, None)
    return list(deduped)


def download_models(keys: list[str], models_dir: Path | str | None = None) -> None:
    """Download each selected engine's weights into the HF cache."""
    # Configure BEFORE importing huggingface_hub so Windows copy-mode patches apply.
    from backend.core.hf_paths import configure_hf_cache

    cache_dir = Path(models_dir) if models_dir else _BACKEND_ROOT / "models"
    configure_hf_cache(cache_dir)

    from huggingface_hub import snapshot_download

    for key in keys:
        spec = MODEL_CATALOG[key]
        print(f"[models] Downloading {spec['label']} ({spec['size']}) …", flush=True)
        kwargs: dict = {"repo_id": spec["repo_id"]}
        patterns = spec.get("allow_patterns")
        if patterns:
            kwargs["allow_patterns"] = patterns
        ignore = spec.get("ignore_patterns")
        if ignore:
            kwargs["ignore_patterns"] = ignore
        snapshot_download(**kwargs)
        for companion in spec.get("companions") or []:
            c_repo = companion["repo_id"]
            print(f"[models]   + companion {c_repo} …", flush=True)
            c_kwargs: dict = {"repo_id": c_repo}
            c_allow = companion.get("allow_patterns")
            if c_allow:
                c_kwargs["allow_patterns"] = c_allow
            snapshot_download(**c_kwargs)
        print(f"[models] {spec['label']} ready.", flush=True)


def list_catalog() -> list[dict[str, str]]:
    """The catalog as ordered, JSON-serializable rows.

    `studio.py` is stdlib-only and cannot import this module (it runs before the
    venv exists), so its model picker shells out to `--list` rather than keeping
    a hand-mirrored copy of the catalog — which is exactly what silently rotted
    when OmniVoice/VoxCPM/Qwen/Whisper were added.
    """
    return [
        {"key": key, "label": entry["label"], "size": entry["size"]}
        for key, entry in MODEL_CATALOG.items()
    ]


def main(argv: list[str] | None = None) -> None:
    p = argparse.ArgumentParser(
        prog="download_models",
        description="Sonora — model downloader",
    )
    p.add_argument(
        "--models",
        help="comma-separated engine keys: " + ", ".join(MODEL_CATALOG),
    )
    p.add_argument("--models-dir", default=None, help="HF cache dir (default: backend/models)")
    p.add_argument(
        "--list",
        action="store_true",
        help="print the catalog as JSON and exit (used by studio.py's picker)",
    )
    args = p.parse_args(argv)

    if args.list:
        import json

        print(json.dumps(list_catalog()))
        return
    if not args.models:
        p.error("--models is required (or pass --list)")
    download_models(parse_model_selection(args.models), args.models_dir)


if __name__ == "__main__":
    main()
