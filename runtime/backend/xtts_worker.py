#!/usr/bin/env python3
"""XTTS worker — runs INSIDE backend/venv-xtts.

Default checkpoint is the Urdu fine-tune
`suhaibrashid17/XTTS-v2-Urdu-FT` (MIT), which adds native `ur` while
keeping the multilingual XTTS-v2 language set. Override with
`model_id` (e.g. `coqui/XTTS-v2`) if you only need the base CPML model.

Speaks newline-delimited JSON on stdin/stdout. The parent process
(backend/core/engines/xtts_engine.py) drives it. All human-readable
logging goes to STDERR so it never corrupts the stdout protocol.

Protocol (one JSON object per line):
  stdin  {"op":"load","device":"cuda","model_id":"suhaibrashid17/XTTS-v2-Urdu-FT"}
         {"op":"synth","text":..,"out_wav":<path>,"ref_audio":<path>,
          "language":"ur","speed":1.0?}
         {"op":"shutdown"}
  stdout {"ok":true,"device":..}                                      (load)
         {"ok":true,"sample_rate":24000,"duration_sec":..,"inference_ms":..}
         {"ok":false,"error":".."}

Audio is written to out_wav (16-bit PCM mono WAV at 24 kHz).
"""

from __future__ import annotations

import importlib.util
import json
import os
import shutil
import sys
import time
import wave
from pathlib import Path

# Protocol output. main() replaces this with the REAL stdout and points fd 1
# at stderr so model-load/tqdm noise can't corrupt the JSON stream.
_OUT = sys.stdout

_DEFAULT_MODEL_ID = "suhaibrashid17/XTTS-v2-Urdu-FT"
_BASE_MODEL_ID = "coqui/XTTS-v2"

# Official XTTS-v2 language ids + Urdu (Urdu-FT).
_XTTS_LANGS = frozenset(
    {
        "en",
        "es",
        "fr",
        "de",
        "it",
        "pt",
        "pl",
        "tr",
        "ru",
        "nl",
        "cs",
        "ar",
        "zh-cn",
        "ja",
        "hu",
        "ko",
        "hi",
        "ur",
    }
)

SAMPLE_RATE = 24000

# Official Urdu-FT card settings (suhaibrashid17/XTTS-v2-Urdu-FT).
# Warm config.json defaults (temp≈0.75) produce unstable / mumbled Urdu.
_URDU_FT_INFER = {
    "temperature": 0.1,
    "length_penalty": 0.1,
    "repetition_penalty": 10.0,
    "top_k": 10,
    "top_p": 0.3,
}

# Keep worker errors short enough for the UI / HTTP clients.
_MAX_ERROR_CHARS = 800


def _log(msg: str) -> None:
    print(msg, file=sys.stderr, flush=True)


def _reply(obj: dict) -> None:
    err = obj.get("error")
    if isinstance(err, str) and len(err) > _MAX_ERROR_CHARS:
        obj = {**obj, "error": err[:_MAX_ERROR_CHARS].rstrip() + "…"}
    _OUT.write(json.dumps(obj) + "\n")
    _OUT.flush()


def _patch_torchaudio_load() -> None:
    """Use soundfile for torchaudio.load — torchcodec needs FFmpeg *shared*
    DLLs on Windows; winget's common full_build is static-only and breaks
    speaker-wav loading even when `torchcodec` itself is installed.
    """
    import numpy as np
    import soundfile as sf
    import torch
    import torchaudio

    def _load(uri, *args, **kwargs):  # noqa: ANN001, ARG001
        path = os.fspath(uri)
        data, sr = sf.read(path, dtype="float32", always_2d=True)
        # soundfile: (frames, channels) → torchaudio: (channels, frames)
        audio = torch.from_numpy(np.ascontiguousarray(data.T))
        return audio, int(sr)

    torchaudio.load = _load  # type: ignore[method-assign]
    _log("[xtts-worker] patched torchaudio.load → soundfile (no FFmpeg/torchcodec IO)")


def _inject_urdu_tokenizer() -> None:
    """Install Sonora's vendored Urdu-FT tokenizer as the XTTS tokenizer module.

    Upstream FT README overwrites site-packages; we inject instead. Load under a
    private module name first — registering an unfinished module at
    ``TTS.tts.layers.xtts.tokenizer`` makes Coqui's import of ``VoiceBpeTokenizer``
    hit a circular ImportError while zh_num2words → TTS → xtts is resolving.

    Loading the FT file still pulls in ``TTS``, which binds the *stock*
    ``VoiceBpeTokenizer`` into ``TTS.tts.models.xtts``. After the swap we must
    re-point that binding so ``load_checkpoint`` / ``inference`` use the Urdu
    tokenizer (stock ``char_limits`` has no ``ur`` → KeyError).
    """
    path = Path(__file__).resolve().parent / "xtts_urdu_tokenizer.py"
    if not path.is_file():
        raise FileNotFoundError(f"Urdu-FT tokenizer missing: {path}")

    temp_name = "_sonora_xtts_urdu_tokenizer"
    target = "TTS.tts.layers.xtts.tokenizer"
    spec = importlib.util.spec_from_file_location(temp_name, path)
    if spec is None or spec.loader is None:
        raise ImportError(f"could not load tokenizer from {path}")
    mod = importlib.util.module_from_spec(spec)
    sys.modules[temp_name] = mod
    spec.loader.exec_module(mod)
    if not hasattr(mod, "VoiceBpeTokenizer"):
        raise ImportError("Urdu-FT tokenizer missing VoiceBpeTokenizer")

    mod.__name__ = target
    mod.__package__ = "TTS.tts.layers.xtts"
    sys.modules[target] = mod
    try:
        import TTS.tts.layers.xtts as xtts_pkg

        xtts_pkg.tokenizer = mod
    except Exception:  # noqa: BLE001
        pass
    try:
        import TTS.tts.models.xtts as xtts_model

        xtts_model.VoiceBpeTokenizer = mod.VoiceBpeTokenizer
        xtts_model.split_sentence = mod.split_sentence
    except Exception:  # noqa: BLE001
        pass
    _log(f"[xtts-worker] injected Urdu-FT tokenizer from {path.name}")


def _write_wav_int16(path: str, samples, sample_rate: int) -> None:
    import numpy as np

    arr = np.asarray(samples)
    if arr.ndim > 1:
        arr = arr.reshape(-1)
    if arr.dtype != np.int16:
        arr = np.clip(arr, -1.0, 1.0)
        arr = (arr * 32767.0).astype(np.int16)
    with wave.open(path, "wb") as w:
        w.setnchannels(1)
        w.setsampwidth(2)
        w.setframerate(int(sample_rate))
        w.writeframes(arr.tobytes())


def _norm_device(device: str | None) -> str:
    d = (device or "auto").lower()
    if d == "auto":
        try:
            import torch

            d = "cuda" if torch.cuda.is_available() else "cpu"
        except Exception:  # noqa: BLE001
            d = "cpu"
    if d == "cuda":
        return "cuda"
    return d


def _normalize_language(value: str | None) -> str:
    raw = (value or "en").strip().lower().replace("_", "-")
    if raw in ("zh", "zh-cn", "zh-hans", "cmn"):
        return "zh-cn"
    if raw in ("pt-br", "pt-pt"):
        return "pt"
    if raw.startswith("en"):
        return "en"
    primary = raw.split("-", 1)[0]
    if raw in _XTTS_LANGS:
        return raw
    if primary in _XTTS_LANGS:
        return primary
    _log(f"[xtts-worker] unsupported language {value!r}; falling back to en")
    return "en"


def _find_hf_snapshot(model_id: str) -> Path | None:
    """Locate a local HF hub snapshot for model_id (if pre-downloaded)."""
    try:
        from huggingface_hub import snapshot_download

        path = snapshot_download(repo_id=model_id, local_files_only=True)
        p = Path(path)
        if (p / "config.json").is_file():
            return p
    except Exception:  # noqa: BLE001
        pass
    return None


def _ensure_aux_files(snapshot: Path) -> None:
    """Copy dvae/mel_stats from base XTTS when an FT snapshot omits them."""
    needed = ("dvae.pth", "mel_stats.pth")
    missing = [name for name in needed if not (snapshot / name).is_file()]
    if not missing:
        return
    base = _find_hf_snapshot(_BASE_MODEL_ID)
    if base is None:
        _log(
            f"[xtts-worker] snapshot missing {missing}; base {_BASE_MODEL_ID} "
            "not cached — load may still succeed if checkpoint is complete"
        )
        return
    for name in missing:
        src = base / name
        if src.is_file():
            shutil.copy2(src, snapshot / name)
            _log(f"[xtts-worker] copied {name} from base XTTS into FT snapshot")


def _is_urdu_ft(model_id: str, snapshot: Path | None) -> bool:
    mid = model_id.lower()
    if "urdu" in mid or mid.endswith("xtts-v2-urdu-ft"):
        return True
    if snapshot is None:
        return False
    try:
        cfg = json.loads((snapshot / "config.json").read_text(encoding="utf-8"))
        langs = cfg.get("languages") or []
        return "ur" in langs
    except Exception:  # noqa: BLE001
        return False


class _Worker:
    def __init__(self) -> None:
        self._tts = None  # TTS.api wrapper OR raw Xtts model
        self._mode = "api"  # "api" | "xtts"
        self._device = "cpu"
        self._model_id = _DEFAULT_MODEL_ID

    def handle(self, req: dict) -> dict:
        op = req.get("op")
        if op == "load":
            return self._load(req)
        if op == "synth":
            return self._synth(req)
        if op == "shutdown":
            self._tts = None
            return {"ok": True}
        return {"ok": False, "error": f"unknown op: {op!r}"}

    def _load(self, req: dict) -> dict:
        # Coqui CPML click-through — still needed when falling back to base.
        os.environ.setdefault("COQUI_TOS_AGREED", "1")
        device = _norm_device(req.get("device"))
        model_id = (req.get("model_id") or _DEFAULT_MODEL_ID).strip()
        self._model_id = model_id
        try:
            _patch_torchaudio_load()
        except Exception as exc:  # noqa: BLE001
            return {"ok": False, "error": f"torchaudio patch failed: {exc}"}

        local = _find_hf_snapshot(model_id)
        use_ft = _is_urdu_ft(model_id, local)
        try:
            if use_ft:
                if local is None:
                    return {
                        "ok": False,
                        "error": (
                            f"Urdu-FT weights not downloaded ({model_id}). "
                            "Download XTTS in the app first."
                        ),
                    }
                _ensure_aux_files(local)
                _inject_urdu_tokenizer()
                from TTS.tts.configs.xtts_config import XttsConfig
                from TTS.tts.models.xtts import Xtts

                _log(f"[xtts-worker] loading Urdu-FT checkpoint from {local}")
                config = XttsConfig()
                config.load_json(str(local / "config.json"))
                model = Xtts.init_from_config(config)
                model.load_checkpoint(
                    config,
                    checkpoint_dir=str(local),
                    vocab_path=str(local / "vocab.json"),
                    eval=True,
                    use_deepspeed=False,
                )
                if device == "cuda":
                    model.cuda()
                else:
                    model.to(device)
                self._tts = model
                self._mode = "xtts"
            else:
                from TTS.api import TTS

                if local is not None:
                    _log(f"[xtts-worker] loading base/local snapshot {local}")
                    config = local / "config.json"
                    self._tts = TTS(
                        model_path=str(local),
                        config_path=str(config) if config.is_file() else None,
                        progress_bar=False,
                    )
                else:
                    _log(
                        "[xtts-worker] loading tts_models/multilingual/"
                        "multi-dataset/xtts_v2"
                    )
                    self._tts = TTS(
                        model_name="tts_models/multilingual/multi-dataset/xtts_v2",
                        progress_bar=False,
                    )
                if device == "cuda":
                    self._tts.to("cuda")
                self._mode = "api"
            self._device = device
        except Exception as exc:  # noqa: BLE001
            self._tts = None
            return {"ok": False, "error": f"load failed: {exc}"}
        _log(f"[xtts-worker] model loaded on {device} (mode={self._mode})")
        return {"ok": True, "device": device, "mode": self._mode, "model_id": model_id}

    def _synth(self, req: dict) -> dict:
        if self._tts is None:
            return {"ok": False, "error": "model not loaded"}
        text = (req.get("text") or "").strip()
        out_wav = req.get("out_wav")
        ref = req.get("ref_audio")
        if not text:
            return {"ok": False, "error": "text must be non-empty"}
        if not out_wav:
            return {"ok": False, "error": "out_wav required"}
        if not ref:
            return {"ok": False, "error": "XTTS clone requires ref_audio"}
        if not Path(ref).is_file():
            return {"ok": False, "error": f"ref_audio not found: {ref}"}

        language = _normalize_language(req.get("language"))
        speed = req.get("speed")
        t0 = time.perf_counter()
        try:
            if self._mode == "xtts":
                self._synth_xtts(text, out_wav, ref, language)
            else:
                self._synth_api(text, out_wav, ref, language, speed)
        except Exception as exc:  # noqa: BLE001
            return {"ok": False, "error": f"generate failed: {exc}"}

        inference_ms = int((time.perf_counter() - t0) * 1000)
        try:
            with wave.open(out_wav, "rb") as w:
                frames = w.getnframes()
                rate = w.getframerate() or SAMPLE_RATE
                duration = float(frames) / float(rate)
                sr = int(rate)
        except Exception as exc:  # noqa: BLE001
            return {"ok": False, "error": f"read wav failed: {exc}"}
        return {
            "ok": True,
            "sample_rate": sr,
            "duration_sec": duration,
            "inference_ms": inference_ms,
        }

    def _synth_api(self, text: str, out_wav: str, ref: str, language: str, speed) -> None:
        kwargs: dict = {
            "text": text,
            "file_path": out_wav,
            "speaker_wav": ref,
            "language": language,
            "split_sentences": True,
        }
        if speed is not None:
            try:
                s = float(speed)
                if abs(s - 1.0) > 1e-3:
                    kwargs["speed"] = s
            except (TypeError, ValueError):
                pass
        try:
            self._tts.tts_to_file(**kwargs)
        except TypeError:
            self._tts.tts_to_file(
                text=text,
                file_path=out_wav,
                speaker_wav=ref,
                language=language,
                split_sentences=True,
            )

    def _synth_xtts(self, text: str, out_wav: str, ref: str, language: str) -> None:
        import torch

        model = self._tts
        # Normalize refs for Urdu — English clone clips are common and
        # benefit from level matching before conditioning.
        sound_norm = bool(getattr(model.config, "sound_norm_refs", False))
        if language == "ur":
            sound_norm = True

        gpt_cond_latent, speaker_embedding = model.get_conditioning_latents(
            audio_path=[ref],
            gpt_cond_len=model.config.gpt_cond_len,
            max_ref_length=model.config.max_ref_len,
            sound_norm_refs=sound_norm,
        )

        if language == "ur":
            infer_kw = dict(_URDU_FT_INFER)
        else:
            infer_kw = {
                "temperature": float(
                    getattr(model.config, "temperature", 0.75) or 0.75
                ),
                "length_penalty": float(
                    getattr(model.config, "length_penalty", 1.0) or 1.0
                ),
                "repetition_penalty": float(
                    getattr(model.config, "repetition_penalty", 5.0) or 5.0
                ),
                "top_k": int(getattr(model.config, "top_k", 50) or 50),
                "top_p": float(getattr(model.config, "top_p", 0.85) or 0.85),
            }

        out = model.inference(
            text=text,
            language=language,
            gpt_cond_latent=gpt_cond_latent,
            speaker_embedding=speaker_embedding,
            enable_text_splitting=True,
            **infer_kw,
        )
        wav = out["wav"]
        if isinstance(wav, torch.Tensor):
            samples = wav.detach().cpu().numpy()
        else:
            samples = wav
        _write_wav_int16(out_wav, samples, SAMPLE_RATE)


def main() -> int:
    global _OUT
    _OUT = os.fdopen(os.dup(1), "w", encoding="utf-8", buffering=1)
    try:
        os.dup2(2, 1)
    except OSError:
        pass
    sys.stdout = sys.stderr

    worker = _Worker()
    for line in sys.stdin:
        line = line.strip()
        if not line:
            continue
        try:
            req = json.loads(line)
        except json.JSONDecodeError as exc:
            _reply({"ok": False, "error": f"bad json: {exc}"})
            continue
        try:
            resp = worker.handle(req)
        except Exception as exc:  # noqa: BLE001
            resp = {"ok": False, "error": f"worker exception: {exc}"}
        _reply(resp)
        if req.get("op") == "shutdown":
            break
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
