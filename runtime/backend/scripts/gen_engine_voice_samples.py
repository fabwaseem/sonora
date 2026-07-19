"""Generate Sonora-branded listen samples for engine catalog voices.

Synthesizes a short welcome clip for every Kokoro / Qwen speaker and writes
WAV files under ``backend/voice_samples/<engine>/<voice_id>.wav``. Once present,
``VoiceRegistry`` exposes ``size_bytes`` so Preview / Download work the same
as custom voices.

Requires the engine's weights (and for Qwen, its isolated venv) to be installed.

Examples::

    # From repo runtime/ with the main venv active:
    python -m backend.scripts.gen_engine_voice_samples
    python -m backend.scripts.gen_engine_voice_samples --engine kokoro
    python -m backend.scripts.gen_engine_voice_samples --engine qwen --force
    python -m backend.scripts.gen_engine_voice_samples --only af_heart,Vivian

Or via studio::

    python studio.py gen-voice-samples
"""

from __future__ import annotations

import argparse
import logging
import sys
from pathlib import Path

_BACKEND_ROOT = Path(__file__).resolve().parents[1]
_RUNTIME_ROOT = _BACKEND_ROOT.parent

# Ensure `import backend…` works when launched as a module or via studio.py.
if str(_RUNTIME_ROOT) not in sys.path:
    sys.path.insert(0, str(_RUNTIME_ROOT))

from backend.core.hf_paths import configure_hf_cache  # noqa: E402

configure_hf_cache(_BACKEND_ROOT / "models")

log = logging.getLogger("gen_engine_voice_samples")

# Engines that expose a speaker catalog (not clone-from-file).
SAMPLE_ENGINES = ("kokoro", "qwen")

# Short, brand-forward lines. Placeholders: {name}.
SAMPLE_SCRIPTS: dict[str, str] = {
    "en": (
        "Hi, I'm {name}. Welcome to Sonora — your local studio for natural AI voices."
    ),
    "en-us": (
        "Hi, I'm {name}. Welcome to Sonora — your local studio for natural AI voices."
    ),
    "en-gb": (
        "Hello, I'm {name}. Welcome to Sonora — your local studio for natural AI voices."
    ),
    "ja": (
        "こんにちは、{name}です。自然なAIボイスのためのローカルスタジオ、"
        "Sonoraへようこそ。"
    ),
    "zh": (
        "你好，我是{name}。欢迎来到 Sonora——你的本地自然 AI 语音工作室。"
    ),
    "ko": (
        "안녕하세요, {name}입니다. 자연스러운 AI 보이스를 위한 로컬 스튜디오 "
        "Sonora에 오신 것을 환영합니다."
    ),
}

# Qwen CustomVoice `language` arg (not BCP-47).
_QWEN_LANG: dict[str, str] = {
    "en": "English",
    "zh": "Chinese",
    "ja": "Japanese",
    "ko": "Korean",
}


def _script_for(voice_name: str, language: str | None) -> str:
    lang = (language or "en").strip().lower()
    template = SAMPLE_SCRIPTS.get(lang) or SAMPLE_SCRIPTS.get(lang.split("-")[0])
    if not template:
        template = SAMPLE_SCRIPTS["en"]
    return template.format(name=voice_name)


def _build_stack():
    """Minimal EngineManager + SynthService + VoiceRegistry (no FastAPI)."""
    from backend.config import get_settings
    from backend.core.engine_manager import EngineManager
    from backend.core.gpu_gate import GpuGate
    from backend.services.synth_cache import SynthCache
    from backend.services.synthesize import SynthService
    from backend.services.voices import VoiceRegistry

    settings = get_settings()
    configure_hf_cache(settings.models_dir)

    registry = VoiceRegistry(
        voices_dir=settings.voices_dir,
        uploads_dir=settings.uploads_dir,
        voice_samples_dir=settings.voice_samples_dir,
    )
    em = EngineManager(
        default_engine=settings.default_engine,
        voices_dir=settings.voices_dir,
        uploads_dir=settings.uploads_dir,
        model_id=settings.model_id,
        device_request=settings.device if settings.device != "auto" else "cuda",
        max_text_chars=settings.max_text_chars,
        default_cfg_scale=settings.default_cfg_scale,
        kokoro_lang_code=settings.kokoro_lang_code,
        chatterbox_model_id=settings.chatterbox_model_id,
        chatterbox_default_language_id=settings.chatterbox_default_language_id,
        chatterbox_default_cfg_weight=settings.chatterbox_default_cfg_weight,
        chatterbox_default_exaggeration=settings.chatterbox_default_exaggeration,
        chatterbox_watermark=settings.chatterbox_watermark,
        omnivoice_model_id=settings.omnivoice_model_id,
        omnivoice_num_step=settings.omnivoice_num_step,
        voxcpm_model_id=settings.voxcpm_model_id,
        voxcpm_inference_timesteps=settings.voxcpm_inference_timesteps,
        qwen_model_id=settings.qwen_model_id,
    )
    for engine in em.list_engines():
        try:
            voices = engine.available_voices()
        except Exception:  # noqa: BLE001
            log.exception("Engine %s failed listing voices", engine.name)
            voices = []
        if voices:
            registry.register_engine_voices(engine.name, voices)

    cache = SynthCache(
        cache_dir=settings.cache_dir / "voice-sample-gen",
        enabled=False,
        max_entries=8,
    )
    gate = GpuGate(settings.synth_timeout_s)
    synth = SynthService(
        engine_manager=em,
        voice_registry=registry,
        max_text_chars=settings.max_text_chars,
        synth_timeout_s=settings.synth_timeout_s,
        default_cfg_scale=settings.default_cfg_scale,
        cache=cache,
        gate=gate,
    )
    return settings, em, synth, registry


def _qwen_ready(em) -> bool:
    try:
        eng = em.get_engine("qwen")
    except Exception:  # noqa: BLE001
        return False
    return bool(getattr(eng, "installed", lambda: False)())


def generate_samples(
    *,
    engines: list[str] | None = None,
    only: set[str] | None = None,
    force: bool = False,
) -> int:
    from backend.services.synthesize import Speaker, SynthRequest

    settings, em, synth, registry = _build_stack()
    out_root = Path(settings.voice_samples_dir)
    out_root.mkdir(parents=True, exist_ok=True)

    wanted = [e for e in (engines or list(SAMPLE_ENGINES)) if e in SAMPLE_ENGINES]
    if not wanted:
        log.error("No valid engines. Choose from: %s", ", ".join(SAMPLE_ENGINES))
        return 1

    ok = 0
    skipped = 0
    failed = 0

    for engine_name in wanted:
        eng = em.get_engine(engine_name)
        catalog = list(eng.available_voices() or [])
        if only:
            catalog = [v for v in catalog if v.id in only]
        if not catalog:
            log.warning("[%s] no voices to generate", engine_name)
            continue

        if engine_name == "qwen" and not _qwen_ready(em):
            log.error(
                "[qwen] isolated env missing — run `python studio.py install-qwen` "
                "and download weights first."
            )
            failed += len(catalog)
            continue

        dest_dir = out_root / engine_name
        dest_dir.mkdir(parents=True, exist_ok=True)
        log.info("[%s] generating %d sample(s) → %s", engine_name, len(catalog), dest_dir)

        for voice in catalog:
            dest = dest_dir / f"{voice.id}.wav"
            if dest.is_file() and not force:
                log.info("  skip %s (exists)", voice.id)
                skipped += 1
                continue

            text = _script_for(voice.name.split("—")[0].split("-")[0].strip(), voice.language)
            log.info("  synth %s …", voice.id)
            try:
                kwargs: dict = {
                    "text": text,
                    "speakers": [Speaker(name="Speaker", voice_id=voice.id)],
                    "engine": engine_name,
                    "force_regenerate": True,
                }
                if engine_name == "kokoro":
                    kwargs["speed"] = 1.0
                elif engine_name == "qwen":
                    lang = _QWEN_LANG.get((voice.language or "en").lower(), "Auto")
                    kwargs["language_id"] = lang
                    kwargs["temperature"] = 0.9
                    kwargs["top_p"] = 0.9
                    kwargs["top_k"] = 50
                    kwargs["repetition_penalty"] = 1.1
                result = synth.synthesize(SynthRequest(**kwargs))
                dest.write_bytes(result.wav_bytes)
                log.info(
                    "  wrote %s (%.1fs, %d Hz)",
                    dest.name,
                    result.duration_sec,
                    result.sample_rate,
                )
                ok += 1
            except Exception as exc:  # noqa: BLE001
                log.error("  FAILED %s: %s", voice.id, exc)
                failed += 1

        # Drop the engine to free VRAM before the next one.
        try:
            eng.unload()
        except Exception:  # noqa: BLE001
            pass

    log.info(
        "Done. generated=%d skipped=%d failed=%d  samples=%s",
        ok,
        skipped,
        failed,
        out_root,
    )
    # Touch registry so a quick probe prints how many are playable now.
    playable = sum(
        1
        for v in registry.list()
        if v.engine in SAMPLE_ENGINES and v.size_bytes and v.size_bytes > 0
    )
    log.info("Playable engine samples now: %d", playable)
    return 0 if failed == 0 else 2


def main(argv: list[str] | None = None) -> int:
    logging.basicConfig(
        level=logging.INFO,
        format="%(asctime)s %(levelname)-7s %(message)s",
    )
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument(
        "--engine",
        action="append",
        dest="engines",
        choices=list(SAMPLE_ENGINES),
        help="Limit to one engine (repeatable). Default: all catalog engines.",
    )
    p.add_argument(
        "--only",
        default="",
        help="Comma-separated voice ids to generate (optional).",
    )
    p.add_argument(
        "--force",
        action="store_true",
        help="Overwrite existing sample WAVs.",
    )
    args = p.parse_args(argv)
    only = {s.strip() for s in args.only.split(",") if s.strip()} or None
    return generate_samples(engines=args.engines, only=only, force=args.force)


if __name__ == "__main__":
    raise SystemExit(main())
