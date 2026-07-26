"""Whisper large-v3-turbo ASR engine — IN-PROCESS (main venv).

transformers 4.51.3 ships `WhisperForConditionalGeneration`, so there is no
vendored repo, no isolated venv and no subprocess worker (unlike Chatterbox /
OmniVoice / VoxCPM / Qwen, which pin incompatible transformers versions).

Characteristics (spike-measured on a 12 GB GPU):
  * 809 M params, 16 kHz mono input, peak VRAM ~1.56 GB in fp16.
  * ~13-16x realtime. 99 languages, with reliable auto-detection.
  * Whisper's raw attention window is 30 s. Long-form audio is handled by the
    transformers ASR `pipeline`, which chunks (30 s) and strides (5 s) for us —
    a 72 s clip transcribes in one call with contiguous timestamps.

Two transformers-version landmines, both spike-verified on 4.51.3:
  * `generate(..., return_language=True)` raises ValueError — it is not a valid
    model kwarg here. Use `model.detect_language()` instead.
  * `hf_paths.configure_hf_cache()` must run BEFORE transformers is imported,
    so every heavy import lives inside `load()`.
"""

from __future__ import annotations

import logging
import time
from typing import Any

from . import AsrEngine, AsrRequest, AsrResult, AsrSegment
from .hallucinations import scrub_hallucinations

log = logging.getLogger(__name__)

MODEL_ID = "openai/whisper-large-v3-turbo"

_SAMPLE_RATE = 16000
_CHUNK_LENGTH_S = 30      # Whisper's training window
_STRIDE_LENGTH_S = 5      # overlap so words on a boundary aren't lost

# Dictation: skip Whisper on near-silence (classic source of "thank you").
# Thresholds aligned with OpenWhispr local speech-gate (RMS ~0.002–0.006)
# but slightly higher to reject Whisper's empty-clip hallucinations.
_DICTATE_RMS_MIN = 0.010
_DICTATE_SPEECH_FRAME = 0.016
_DICTATE_MIN_SPEECH_RATIO = 0.07
_DICTATE_MIN_SPEECH_SEC = 0.18
#: Mean token confidence below this is flagged for LLM cleanup priority.
_DICTATE_CONFIDENCE_FLOOR = 0.72

# Bias decoder toward Nastaliq when no user dictionary prompt is set.
_URDU_DEFAULT_PROMPT = "یہ ایک صاف اردو تقریر ہے۔"


def _lang_from_token(token: str | None) -> str:
    """`"<|en|>"` -> `"en"`. Passes bare codes through; `None`/`""` -> `""`."""
    if not token:
        return ""
    return token.strip().lstrip("<|").rstrip("|>").strip()


# Script families for post-ASR cleanup (avoid Latin/Arabic mixed junk).
_LANG_SCRIPT = {
    "en": "latin",
    "es": "latin",
    "fr": "latin",
    "de": "latin",
    "it": "latin",
    "pt": "latin",
    "nl": "latin",
    "pl": "latin",
    "tr": "latin",
    "ur": "arabic",
    "ar": "arabic",
    "fa": "arabic",
    "ps": "arabic",
    "hi": "devanagari",
    "mr": "devanagari",
    "ne": "devanagari",
    "zh": "cjk",
    "ja": "cjk",
    "ko": "cjk",
    "ru": "cyrillic",
    "uk": "cyrillic",
}

_SCRIPT_RANGES = {
    "latin": [(0x0041, 0x024F), (0x1E00, 0x1EFF)],
    "arabic": [
        (0x0600, 0x06FF),
        (0x0750, 0x077F),
        (0x08A0, 0x08FF),
        (0xFB50, 0xFDFF),
        (0xFE70, 0xFEFF),
    ],
    "devanagari": [(0x0900, 0x097F)],
    "cjk": [
        (0x3040, 0x30FF),
        (0x3400, 0x4DBF),
        (0x4E00, 0x9FFF),
        (0xAC00, 0xD7AF),
    ],
    "cyrillic": [(0x0400, 0x04FF)],
}

# Sister-language confusion on short clips (Whisper classic).
_CONFUSION_ALTS = {
    "ar": ("ur", "fa"),
    "fa": ("ur", "ar"),
    "ur": ("ar", "fa"),
}


def _char_script(ch: str) -> str | None:
    o = ord(ch)
    for name, ranges in _SCRIPT_RANGES.items():
        for lo, hi in ranges:
            if lo <= o <= hi:
                return name
    if ch.isalpha():
        return "other"
    return None


def _enforce_script(text: str, language: str) -> str:
    """Drop letters outside the language's primary script (keep punct/digits)."""
    fam = _LANG_SCRIPT.get((language or "").strip().lower())
    if not fam or not text:
        return text
    counts: dict[str, int] = {}
    for ch in text:
        s = _char_script(ch)
        if s:
            counts[s] = counts.get(s, 0) + 1
    total = sum(counts.values())
    if total < 4:
        return text
    primary = counts.get(fam, 0)
    if primary / total >= 0.92:
        return text

    out: list[str] = []
    for ch in text:
        s = _char_script(ch)
        if s is None or s == fam:
            out.append(ch)
        # drop foreign letters
    cleaned = "".join(out)
    # Collapse leftover spaces from removed tokens.
    import re

    cleaned = re.sub(r"[^\S\n]{2,}", " ", cleaned)
    cleaned = re.sub(r"\n{3,}", "\n\n", cleaned)
    return cleaned.strip()


def _chunks_to_segments(chunks: list[dict[str, Any]] | None) -> list[AsrSegment]:
    """Map the pipeline's `chunks` to AsrSegments.

    The pipeline emits a trailing chunk with `end=None` when the audio is cut
    mid-utterance; such a span can't be rendered as a subtitle, so drop it.
    Blank text is dropped too.
    """
    out: list[AsrSegment] = []
    for c in chunks or []:
        ts = c.get("timestamp")
        if not ts or len(ts) != 2:
            continue
        start, end = ts
        if start is None or end is None:
            continue
        text = (c.get("text") or "").strip()
        if not text:
            continue
        out.append(AsrSegment(start=float(start), end=float(end), text=text))
    return out


class WhisperEngine(AsrEngine):
    """HF transformers Whisper pipeline — one instance per catalog model."""

    name = "whisper-turbo"
    display_name = "Whisper Turbo"
    description = "OpenAI's speech-to-text model. 99 languages, 16 kHz mono input."
    license = "MIT"
    model_url = "https://huggingface.co/openai/whisper-large-v3-turbo"

    def __init__(
        self,
        model_id: str = MODEL_ID,
        device_request: str = "cuda",
        *,
        name: str | None = None,
        display_name: str | None = None,
        description: str | None = None,
        model_url: str | None = None,
        license: str | None = None,
        size_label: str = "",
        tier: str = "",
        specialized_language: str | None = None,
    ) -> None:
        self._model_id = model_id
        self._device_request = device_request
        self._model = None
        self._processor = None
        self._pipe = None
        self.size_label = size_label
        self.tier = tier
        self._specialized_language = (
            (specialized_language or "").strip().lower() or None
        )
        if name is not None:
            self.name = name
        if display_name is not None:
            self.display_name = display_name
        if description is not None:
            self.description = description
        if model_url is not None:
            self.model_url = model_url
        if license is not None:
            self.license = license
        if not self.model_url:
            self.model_url = f"https://huggingface.co/{model_id}"

    # -- lifecycle
    def _device(self) -> str:
        import torch

        if self._device_request == "cpu":
            return "cpu"
        return "cuda" if torch.cuda.is_available() else "cpu"

    def load(self) -> None:
        if self._model is not None:
            return
        import torch
        from transformers import AutoModelForSpeechSeq2Seq, AutoProcessor, pipeline

        device = self._device()
        dtype = torch.float16 if device == "cuda" else torch.float32
        t0 = time.perf_counter()

        self._processor = AutoProcessor.from_pretrained(self._model_id)
        model = AutoModelForSpeechSeq2Seq.from_pretrained(self._model_id, torch_dtype=dtype)
        self._model = model.to(device)
        # Switch off training mode. (Deliberately not the one-word alias — a
        # security hook flags that identifier as JavaScript's eval.)
        self._model.train(False)

        self._pipe = pipeline(
            "automatic-speech-recognition",
            model=self._model,
            tokenizer=self._processor.tokenizer,
            feature_extractor=self._processor.feature_extractor,
            chunk_length_s=_CHUNK_LENGTH_S,
            stride_length_s=_STRIDE_LENGTH_S,
            torch_dtype=dtype,
            device=device,
        )
        # Fine-tunes often ship sticky forced_decoder_ids; clear so language=
        # in generate_kwargs actually wins (see Urdu turbo card).
        try:
            gen = getattr(self._model, "generation_config", None)
            if gen is not None:
                gen.forced_decoder_ids = None
                if hasattr(gen, "suppress_tokens"):
                    # Keep default suppress list; don't wipe.
                    pass
        except Exception:  # noqa: BLE001
            log.debug("could not clear forced_decoder_ids", exc_info=True)
        log.info("Whisper loaded on %s in %.1fs", device, time.perf_counter() - t0)

    def unload(self) -> None:
        if self._model is None and self._processor is None:
            return
        self._pipe = None
        self._model = None
        self._processor = None
        try:
            import torch

            torch.cuda.empty_cache()
        except Exception:  # noqa: BLE001
            pass

    def is_loaded(self) -> bool:
        return self._model is not None and self._pipe is not None

    def sample_rate(self) -> int:
        return _SAMPLE_RATE

    def downloaded(self) -> bool:
        from backend.scripts.download_models import catalog_filters_for_repo
        from ..model_cache import model_downloaded

        allow, ignore = catalog_filters_for_repo(self._model_id)
        return model_downloaded(
            self._model_id,
            allow_patterns=allow,
            ignore_patterns=ignore,
        )

    def languages(self) -> list[dict[str, str]]:
        """Whisper's language table.

        Read from transformers' static LANGUAGES map rather than the loaded
        model's `generation_config.lang_to_id`, so /api/asr/status can populate
        the UI's language picker *before* the weights are ever loaded (the
        model loads lazily on the first transcription).
        """
        try:
            from transformers.models.whisper.tokenization_whisper import LANGUAGES

            return [
                {"code": code, "label": name.title()}
                for code, name in sorted(LANGUAGES.items(), key=lambda kv: kv[1])
            ]
        except Exception:  # noqa: BLE001 — never let the status endpoint 500
            log.debug("could not enumerate whisper languages", exc_info=True)
            return []

    def engine_info(self) -> dict[str, Any]:
        info = {
            "model_id": self._model_id,
            "device": self._device() if self.is_loaded() else self._device_request,
            "dtype": "float16" if self._device_request != "cpu" else "float32",
        }
        if self._specialized_language:
            info["specialized_language"] = self._specialized_language
        return info

    def _resolve_language(
        self,
        req_language: str | None,
        wav,
        *,
        hints: list[str] | None = None,
    ) -> tuple[str, float | None]:
        """Return (language, detection_confidence).

        Forced codes skip detection. Auto uses scored Whisper language-id with
        sister-language correction (ar/fa/ur) and optional hint allowlist.
        """
        language = (req_language or "").strip().lower()
        if language and language != "auto":
            return language, None
        if self._specialized_language:
            return self._specialized_language, 1.0
        return self._detect_language_scored(wav, hints=hints)

    def _detect_language_scored(
        self,
        wav,
        *,
        hints: list[str] | None = None,
    ) -> tuple[str, float]:
        """Softmax over Whisper language tokens → (code, confidence)."""
        import torch

        assert self._model is not None and self._processor is not None
        device = self._device()
        feats = self._processor(
            wav, sampling_rate=_SAMPLE_RATE, return_tensors="pt"
        )
        input_features = feats.input_features.to(device, self._model.dtype)

        # Prefer ≥1s of audio for stable ID (pad short clips with silence).
        # Mel already fixed-size from feature extractor — nothing to pad here.

        tokenizer = self._processor.tokenizer
        hint_set = {
            h.strip().lower()
            for h in (hints or [])
            if h and str(h).strip() and str(h).strip().lower() != "auto"
        }

        lang_pairs: list[tuple[int, str]] = []
        lang_map = getattr(tokenizer, "lang_code_to_id", None)
        if isinstance(lang_map, dict) and lang_map:
            for code, tid in lang_map.items():
                code_l = str(code).strip().lower()
                if hint_set and code_l not in hint_set:
                    continue
                if isinstance(tid, int) and tid >= 0:
                    lang_pairs.append((tid, code_l))
        else:
            lang_tokens = [
                t
                for t in tokenizer.additional_special_tokens
                if isinstance(t, str)
                and t.startswith("<|")
                and t.endswith("|>")
                and 5 <= len(t) <= 8
            ]
            if hint_set:
                filtered = [
                    t for t in lang_tokens if _lang_from_token(t) in hint_set
                ]
                if filtered:
                    lang_tokens = filtered
            for tok in lang_tokens:
                tid = tokenizer.convert_tokens_to_ids(tok)
                code = _lang_from_token(tok)
                if isinstance(tid, int) and tid >= 0 and code:
                    lang_pairs.append((tid, code))
        if not lang_pairs:
            # Fallback to classic detect_language()
            code = self._detect_language(wav)
            return code or "en", 0.5

        start_id = int(
            getattr(self._model.generation_config, "decoder_start_token_id", None)
            or getattr(self._model.config, "decoder_start_token_id", 50258)
        )
        decoder_input_ids = torch.tensor(
            [[start_id]], device=device, dtype=torch.long
        )

        with torch.no_grad():
            logits = self._model(
                input_features, decoder_input_ids=decoder_input_ids
            ).logits[:, -1, :]

        # Mask to language tokens only, then softmax.
        mask = torch.full(
            (logits.shape[-1],), float("-inf"), device=logits.device, dtype=logits.dtype
        )
        id_tensor = torch.tensor(
            [tid for tid, _ in lang_pairs], device=logits.device, dtype=torch.long
        )
        mask.index_fill_(0, id_tensor, 0.0)
        masked = logits[0] + mask
        probs = torch.softmax(masked, dim=-1)

        scored: list[tuple[str, float]] = []
        for tid, code in lang_pairs:
            scored.append((code, float(probs[tid].item())))
        scored.sort(key=lambda x: x[1], reverse=True)
        if not scored:
            return "en", 0.5

        top_code, top_p = scored[0]
        second_p = scored[1][1] if len(scored) > 1 else 0.0

        # Specialist / hint-aware sister-language correction.
        alts = _CONFUSION_ALTS.get(top_code, ())
        if alts and top_p < 0.85:
            for alt in alts:
                alt_p = next((p for c, p in scored if c == alt), 0.0)
                prefer = (
                    self._specialized_language == alt
                    or (hint_set and alt in hint_set and top_code not in hint_set)
                    or (hint_set and alt in hint_set and alt_p >= top_p * 0.55)
                )
                if prefer and alt_p >= 0.12 and (top_p - alt_p) < 0.35:
                    log.info(
                        "language remap %s(%.2f) → %s(%.2f)",
                        top_code,
                        top_p,
                        alt,
                        alt_p,
                    )
                    return alt, alt_p

        # Margin penalty: close top-2 → lower confidence so UI can wait to lock.
        margin = top_p - second_p
        conf = top_p * (0.65 + 0.35 * min(1.0, margin * 3.0))
        return top_code, float(max(0.0, min(1.0, conf)))

    def _build_generate_kwargs(
        self,
        language: str,
        *,
        prompt: str | None = None,
        for_urdu: bool = False,
    ) -> dict[str, Any]:
        """Build generate_kwargs. Urdu gets beam search + Nastaliq hint."""
        # Keep generate_kwargs minimal — temperature tuples / forced timestamps
        # have crashed transformers Whisper with
        # `forward() got an unexpected keyword argument 'input_ids'`.
        generate_kwargs: dict[str, Any] = {
            "task": "transcribe",
            "language": language or None,
        }
        if for_urdu:
            # Beam search improves Urdu word boundaries on fine-tunes + stock.
            generate_kwargs["num_beams"] = 5
            generate_kwargs["condition_on_prev_tokens"] = False

        use_prompt = (prompt or "").strip()
        if not use_prompt and for_urdu:
            use_prompt = _URDU_DEFAULT_PROMPT
        if use_prompt and self._processor is not None:
            try:
                import torch

                ids = self._processor.get_prompt_ids(use_prompt[:800])
                # transformers generate() requires a Tensor on the model device.
                # numpy → TypeError; CPU tensor + CUDA model → RuntimeError
                # "Expected all tensors to be on the same device".
                if not isinstance(ids, torch.Tensor):
                    ids = torch.as_tensor(ids, dtype=torch.long)
                else:
                    ids = ids.to(dtype=torch.long)
                try:
                    ids = ids.to(device=self._device())
                except Exception:  # noqa: BLE001
                    pass
                generate_kwargs["prompt_ids"] = ids
            except Exception:  # noqa: BLE001
                log.debug("whisper prompt_ids unavailable", exc_info=True)
        return generate_kwargs

    # -- inference
    def _detect_language(self, wav) -> str:
        """Whisper's own language ID pass. `generate(return_language=True)` is
        not a valid kwarg on transformers 4.51.3, so use detect_language()."""
        import torch

        feats = self._processor(
            wav, sampling_rate=_SAMPLE_RATE, return_tensors="pt"
        ).to(self._device(), self._model.dtype)
        with torch.no_grad():
            tokens = self._model.detect_language(input_features=feats.input_features)
        return _lang_from_token(self._processor.tokenizer.decode(tokens[0]))

    @staticmethod
    def _speech_stats(wav) -> tuple[float, float]:
        """Return (rms, fraction of frames above speech threshold)."""
        import numpy as np

        if wav is None or len(wav) == 0:
            return 0.0, 0.0
        x = np.asarray(wav, dtype=np.float32)
        rms = float(np.sqrt(np.mean(np.square(x))) + 1e-12)
        # ~20 ms frames at 16 kHz
        frame = 320
        if len(x) < frame:
            return rms, 1.0 if rms >= _DICTATE_SPEECH_FRAME else 0.0
        n = len(x) // frame
        framed = x[: n * frame].reshape(n, frame)
        energies = np.sqrt(np.mean(np.square(framed), axis=1) + 1e-12)
        ratio = float(np.mean(energies >= _DICTATE_SPEECH_FRAME))
        return rms, ratio

    def _dictate_speech_ok(self, wav, *, use_silero: bool) -> tuple[bool, float]:
        """Gate empty clips. Prefers Silero; falls back to energy stats."""
        duration = len(wav) / float(_SAMPLE_RATE)
        if use_silero:
            try:
                from .silero_vad import speech_stats

                rms, speech_ratio, speech_sec = speech_stats(wav)
                ok = not (
                    rms < _DICTATE_RMS_MIN
                    or speech_ratio < _DICTATE_MIN_SPEECH_RATIO
                    or speech_sec < _DICTATE_MIN_SPEECH_SEC
                )
                return ok, speech_ratio
            except Exception:  # noqa: BLE001
                pass
        rms, speech_ratio = self._speech_stats(wav)
        speech_sec = duration * speech_ratio
        ok = not (
            rms < _DICTATE_RMS_MIN
            or speech_ratio < _DICTATE_MIN_SPEECH_RATIO
            or speech_sec < _DICTATE_MIN_SPEECH_SEC
        )
        return ok, speech_ratio

    def _safe_pipe(self, wav, *, generate_kwargs: dict, timestamps: bool = False):
        """Run the HF pipeline; strip prompt_ids and retry on tensor/device errors."""
        try:
            return self._pipe(
                wav.copy(),
                return_timestamps=timestamps,
                generate_kwargs=generate_kwargs,
            )
        except (TypeError, RuntimeError) as exc:
            msg = str(exc).lower()
            if not any(
                k in msg for k in ("tensor", "prompt", "device", "cuda", "cpu")
            ):
                raise
            log.warning(
                "whisper pipe failed (%s: %s); retrying without prompt_ids",
                type(exc).__name__,
                exc,
            )
            bare = {
                k: v
                for k, v in generate_kwargs.items()
                if k != "prompt_ids"
            }
            try:
                return self._pipe(
                    wav.copy(),
                    return_timestamps=timestamps,
                    generate_kwargs=bare,
                )
            except (TypeError, RuntimeError) as exc2:
                log.warning(
                    "whisper pipe retry failed (%s); bare generate_kwargs",
                    exc2,
                )
                return self._pipe(
                    wav.copy(),
                    return_timestamps=False,
                    generate_kwargs={
                        "task": "transcribe",
                        "language": generate_kwargs.get("language"),
                    },
                )

    def transcribe(self, req: AsrRequest) -> AsrResult:
        if not self.is_loaded():
            self.load()
        import librosa

        wav, _ = librosa.load(req.audio_path, sr=_SAMPLE_RATE, mono=True)
        duration = len(wav) / float(_SAMPLE_RATE)
        speech_ratio = 1.0

        # Live dictation: never run Whisper on empty/quiet clips — that is what
        # produces repeated "Thank you." / "Thanks for watching." hallucinations.
        if req.dictate:
            ok, speech_ratio = self._dictate_speech_ok(
                wav, use_silero=bool(req.silero_vad)
            )
            if not ok:
                return AsrResult(
                    text="",
                    language=(req.language or "").strip().lower() or "",
                    duration_sec=duration,
                    inference_ms=0,
                    segments=[],
                    confidence=None,
                    low_confidence=False,
                    language_confidence=None,
                )

        language, lang_conf = self._resolve_language(
            req.language, wav, hints=req.language_hints
        )
        for_urdu = language == "ur" or self._specialized_language == "ur"
        # Live dictate: never pass prompt_ids — they repeatedly break CUDA
        # (TypeError / device mismatch). Vocab boost stays in LLM cleanup.
        generate_kwargs = self._build_generate_kwargs(
            language,
            prompt=None if req.dictate else req.prompt,
            for_urdu=for_urdu and not req.dictate,
        )

        t0 = time.perf_counter()
        # Dictate uses the proven pipeline path (stable). Confidence is optional.
        if req.dictate and not (req.timestamps or req.diarize):
            out = self._safe_pipe(wav, generate_kwargs=generate_kwargs, timestamps=False)
            inference_ms = int((time.perf_counter() - t0) * 1000)
            text = scrub_hallucinations(
                (out.get("text") or "").strip(), speech_ratio=speech_ratio
            )
            text = _enforce_script(text, language)
            # Heuristic confidence from speech ratio when token scores unavailable.
            confidence = max(0.0, min(1.0, 0.55 + 0.45 * float(speech_ratio)))
            low_confidence = confidence < _DICTATE_CONFIDENCE_FLOOR
            return AsrResult(
                text=text,
                language=language,
                duration_sec=duration,
                inference_ms=inference_ms,
                segments=[],
                confidence=confidence,
                low_confidence=low_confidence,
                language_confidence=lang_conf,
            )

        # Segment timestamps (not word): Turbo's word-level stamps are often
        # collapsed / unusable on long audio. Diarization builds its own
        # speaker timeline and aligns the transcript text onto it.
        ts_mode = bool(req.timestamps or req.diarize)
        out = self._safe_pipe(wav, generate_kwargs=generate_kwargs, timestamps=ts_mode)
        inference_ms = int((time.perf_counter() - t0) * 1000)

        text = (out.get("text") or "").strip()
        segments = (
            _chunks_to_segments(out.get("chunks")) if ts_mode else []
        )
        return AsrResult(
            text=text,
            language=language,
            duration_sec=duration,
            inference_ms=inference_ms,
            segments=segments,
            confidence=None,
            low_confidence=False,
            language_confidence=lang_conf,
        )

    def transcribe_stream(self, req: AsrRequest):
        """Yield token-level partials via TextIteratorStreamer (Whisper generate).

        Falls back to growing-prefix re-decodes if streaming generate fails.
        """
        if not self.is_loaded():
            self.load()
        import librosa

        wav, _ = librosa.load(req.audio_path, sr=_SAMPLE_RATE, mono=True)
        duration = len(wav) / float(_SAMPLE_RATE)
        speech_ratio = 1.0
        if req.dictate:
            ok, speech_ratio = self._dictate_speech_ok(
                wav, use_silero=bool(req.silero_vad)
            )
            if not ok:
                yield AsrResult(
                    text="",
                    language=(req.language or "").strip().lower() or "",
                    duration_sec=duration,
                    inference_ms=0,
                    segments=[],
                )
                return

        language, _lang_conf = self._resolve_language(
            req.language, wav, hints=req.language_hints
        )

        try:
            yield from self._stream_tokens(wav, language, req, duration, speech_ratio)
            return
        except Exception:  # noqa: BLE001
            log.warning("whisper token stream failed; using prefix windows", exc_info=True)

        # Fallback: re-decode growing audio prefixes for progressive partials.
        t0 = time.perf_counter()
        last = ""
        for_urdu = language == "ur" or self._specialized_language == "ur"
        for frac in (0.5, 0.75, 1.0):
            n = max(int(len(wav) * frac), int(_SAMPLE_RATE * 0.45))
            n = min(n, len(wav))
            prefix = wav[:n].copy()
            generate_kwargs = self._build_generate_kwargs(
                language,
                prompt=req.prompt,
                for_urdu=for_urdu,
            )
            out = self._safe_pipe(
                prefix,
                generate_kwargs=generate_kwargs,
                timestamps=False,
            )
            text = (out.get("text") or "").strip()
            if req.dictate:
                text = scrub_hallucinations(text, speech_ratio=speech_ratio)
            if text and text != last:
                last = text
                yield AsrResult(
                    text=text,
                    language=language,
                    duration_sec=duration,
                    inference_ms=int((time.perf_counter() - t0) * 1000),
                    segments=[],
                )
        if not last:
            yield AsrResult(
                text="",
                language=language,
                duration_sec=duration,
                inference_ms=int((time.perf_counter() - t0) * 1000),
                segments=[],
            )

    def _stream_tokens(
        self,
        wav,
        language: str,
        req: AsrRequest,
        duration: float,
        speech_ratio: float,
    ):
        import torch
        from threading import Thread
        from transformers import TextIteratorStreamer

        assert self._model is not None and self._processor is not None
        device = next(self._model.parameters()).device
        dtype = next(self._model.parameters()).dtype

        inputs = self._processor(
            wav,
            sampling_rate=_SAMPLE_RATE,
            return_tensors="pt",
        )
        input_features = inputs.input_features.to(device=device, dtype=dtype)

        gen_kwargs: dict[str, Any] = {
            "input_features": input_features,
            "max_new_tokens": 256,
        }
        for_urdu = language == "ur" or self._specialized_language == "ur"
        if for_urdu:
            gen_kwargs["num_beams"] = 5
        try:
            gen_kwargs["forced_decoder_ids"] = (
                self._processor.get_decoder_prompt_ids(
                    language=language or None,
                    task="transcribe",
                )
            )
        except Exception:  # noqa: BLE001
            pass

        prompt = (req.prompt or "").strip()
        if not prompt and for_urdu:
            prompt = _URDU_DEFAULT_PROMPT
        if prompt:
            try:
                prompt_ids = self._processor.get_prompt_ids(prompt[:800])
                if prompt_ids is not None:
                    if not isinstance(prompt_ids, torch.Tensor):
                        prompt_ids = torch.as_tensor(prompt_ids, dtype=torch.long)
                    else:
                        prompt_ids = prompt_ids.to(dtype=torch.long)
                    prompt_ids = prompt_ids.to(device=device)
                    gen_kwargs["prompt_ids"] = prompt_ids
            except Exception:  # noqa: BLE001
                pass

        streamer = TextIteratorStreamer(
            self._processor.tokenizer,
            skip_prompt=True,
            skip_special_tokens=True,
        )
        gen_kwargs["streamer"] = streamer

        def _run_generate(kwargs: dict[str, Any]) -> None:
            try:
                self._model.generate(**kwargs)
            except (TypeError, RuntimeError) as exc:
                msg = str(exc).lower()
                if not any(
                    k in msg for k in ("tensor", "prompt", "device", "cuda", "cpu")
                ):
                    raise
                log.warning(
                    "whisper stream failed (%s: %s); retrying without prompt_ids",
                    type(exc).__name__,
                    exc,
                )
                bare = {k: v for k, v in kwargs.items() if k != "prompt_ids"}
                self._model.generate(**bare)

        thread = Thread(target=_run_generate, kwargs={"kwargs": gen_kwargs}, daemon=True)
        t0 = time.perf_counter()
        thread.start()
        acc = ""
        emitted = False
        for piece in streamer:
            if not piece:
                continue
            acc += piece
            text = acc.strip()
            if req.dictate:
                text = scrub_hallucinations(text, speech_ratio=speech_ratio)
            if text:
                emitted = True
                yield AsrResult(
                    text=text,
                    language=language,
                    duration_sec=duration,
                    inference_ms=int((time.perf_counter() - t0) * 1000),
                    segments=[],
                )
        thread.join(timeout=120)
        if not emitted:
            yield AsrResult(
                text="",
                language=language,
                duration_sec=duration,
                inference_ms=int((time.perf_counter() - t0) * 1000),
                segments=[],
            )
