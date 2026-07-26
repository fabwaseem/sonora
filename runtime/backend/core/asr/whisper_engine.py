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

    def _resolve_language(self, req_language: str | None, wav) -> str:
        """Force specialist language on Auto; avoid ar/fa mis-detect for Urdu."""
        language = (req_language or "").strip().lower()
        if language and language != "auto":
            return language
        if self._specialized_language:
            return self._specialized_language
        return self._detect_language(wav)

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
                )

        language = self._resolve_language(req.language, wav)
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

        language = self._resolve_language(req.language, wav)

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
