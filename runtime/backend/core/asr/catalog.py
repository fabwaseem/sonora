"""ASR model catalog — speech-to-text counterparts to TTS MODEL_CATALOG.

Kept separate from TTS engines so Whisper never appears in the voice
synthesizer selector. Download/delete still reuse the shared HF downloader
via keys listed in MODEL_CATALOG / DOWNLOADABLE.
"""

from __future__ import annotations

from typing import Any

#: Ordered for UI display: fast → recommended → quality.
ASR_CATALOG: dict[str, dict[str, Any]] = {
    "whisper-tiny": {
        "repo_id": "openai/whisper-tiny",
        "size": "~150 MB",
        "label": "Whisper Tiny",
        "display_name": "Whisper Tiny",
        "description": "Fastest draft transcription. Ideal for quick previews on any machine.",
        "tier": "fastest",
        "license": "MIT",
        "model_url": "https://huggingface.co/openai/whisper-tiny",
    },
    "whisper-small": {
        "repo_id": "openai/whisper-small",
        "size": "~1.0 GB",
        "label": "Whisper Small",
        "display_name": "Whisper Small",
        "description": "Fast everyday transcription with solid accuracy for clear speech.",
        "tier": "fast",
        "license": "MIT",
        "model_url": "https://huggingface.co/openai/whisper-small",
    },
    "whisper-turbo": {
        "repo_id": "openai/whisper-large-v3-turbo",
        "size": "~1.6 GB",
        "label": "Whisper Turbo",
        "display_name": "Whisper Turbo",
        "description": "Recommended default. Near large-v3 quality at a fraction of the wait.",
        "tier": "balanced",
        "license": "MIT",
        "model_url": "https://huggingface.co/openai/whisper-large-v3-turbo",
    },
    "whisper-distil": {
        "repo_id": "distil-whisper/distil-large-v3",
        "size": "~1.5 GB",
        "label": "Distil Whisper",
        "display_name": "Distil Whisper",
        "description": "Extra-fast distilled large-v3. Excellent for English long-form audio.",
        "tier": "speed",
        "license": "MIT",
        "model_url": "https://huggingface.co/distil-whisper/distil-large-v3",
    },
    "whisper-large-v3": {
        "repo_id": "openai/whisper-large-v3",
        "size": "~3.0 GB",
        "label": "Whisper Large v3",
        "display_name": "Whisper Large v3",
        "description": "Best overall accuracy for multilingual and difficult audio.",
        "tier": "quality",
        "license": "MIT",
        "model_url": "https://huggingface.co/openai/whisper-large-v3",
    },
    # sherpa-onnx Parakeet / Nemotron (URL packs, not HF snapshot).
    "parakeet-tdt": {
        "repo_id": "local/parakeet-tdt",
        "size": "~650 MB",
        "label": "Parakeet TDT",
        "display_name": "Parakeet TDT 0.6B",
        "description": (
            "NVIDIA Parakeet offline ASR (sherpa-onnx). Fast dictation with "
            "strong punctuation — prefer for English-first low latency."
        ),
        "tier": "speed",
        "license": "CC-BY-4.0",
        "model_url": (
            "https://github.com/k2-fsa/sherpa-onnx/releases/download/asr-models/"
            "sherpa-onnx-nemo-parakeet-tdt-0.6b-v3-int8.tar.bz2"
        ),
        "engine_class": "parakeet",
    },
    "nemotron-streaming": {
        "repo_id": "local/nemotron-streaming",
        "size": "~600 MB",
        "label": "Nemotron Streaming",
        "display_name": "Nemotron Streaming EN",
        "description": (
            "NVIDIA Nemotron 560ms streaming ASR (sherpa-onnx). Best live "
            "partials for dictation; English-focused."
        ),
        "tier": "streaming",
        "license": "CC-BY-4.0",
        "model_url": (
            "https://github.com/k2-fsa/sherpa-onnx/releases/download/asr-models/"
            "sherpa-onnx-nemotron-speech-streaming-en-0.6b-560ms-int8-2026-04-25.tar.bz2"
        ),
        "engine_class": "parakeet",
    },
}

#: Default when no `.last_asr` is saved.
DEFAULT_ASR_ENGINE = "whisper-turbo"

#: Legacy download key still accepted (same weights as whisper-turbo).
LEGACY_WHISPER_KEY = "whisper"


def asr_download_keys() -> frozenset[str]:
    return frozenset(ASR_CATALOG) | {LEGACY_WHISPER_KEY}


def normalize_asr_name(name: str) -> str:
    """Map legacy / removed catalog keys onto current engines."""
    n = (name or "").strip().lower()
    if n == LEGACY_WHISPER_KEY:
        return DEFAULT_ASR_ENGINE
    # Removed Urdu fine-tunes — fall back to the recommended general model.
    if n in {"whisper-urdu", "whisper-urdu-turbo"}:
        return DEFAULT_ASR_ENGINE
    return n
