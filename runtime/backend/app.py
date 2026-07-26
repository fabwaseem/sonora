"""FastAPI application entrypoint."""

from __future__ import annotations

# Configure the HuggingFace cache BEFORE importing anything that
# touches transformers / kokoro / huggingface_hub. Settings() reads
# models_dir from env / .env, so HF_HOME is set from the configured
# value before the engines load.
import os as _os
from pathlib import Path as _Path

_BACKEND_ROOT = _Path(__file__).resolve().parent
_DEFAULT_MODELS_DIR = _BACKEND_ROOT / "models"
_models_dir = _Path(
    _os.environ.get("MODELS_DIR", str(_DEFAULT_MODELS_DIR))
).expanduser().resolve()

from .core.hf_paths import configure_hf_cache as _configure_hf_cache
_configure_hf_cache(_models_dir)

import logging
import threading
from contextlib import asynccontextmanager
from pathlib import Path
from typing import AsyncIterator

from fastapi import FastAPI, Request
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import JSONResponse

from .api.asr import router as asr_router
from .api.access import router as access_router
from .api.cache import router as cache_router
from .api.download import router as download_router
from .api.engines import router as engines_router
from .api.health import router as health_router
from .api.stream import router as stream_router
from .api.synthesize import router as synthesize_router
from .api.system import router as system_router
from .api.voices import router as voices_router
from .config import BACKEND_ROOT, Settings, get_settings
from .core.engine_manager import EngineManager
from .core.exceptions import BackendError
from .core.version import get_version
from .services.api_access import ensure_api_key, load_api_access
from .services.chatterbox_install import ChatterboxInstaller, EngineEnvInstaller
from .services.model_download import ModelDownloader
from .services.model_delete import ModelDeleter
from .services.engine_uninstall import EngineEnvUninstaller
from .services.join_cache import JoinCache
from .services.synth_cache import SynthCache
from .core.asr.engine_manager import AsrEngineManager
from .core.gpu_gate import GpuGate
from .services.asr_cache import AsrCache
from .services.synthesize import SynthService
from .services.transcribe import AsrService
from .services.voices import VoiceRegistry

log = logging.getLogger(__name__)


def _configure_logging(level: str) -> None:
    """Console + rotating file under backend/logs (Tauri discards stdio)."""
    fmt = "%(asctime)s %(levelname)-7s [%(name)s] %(message)s"
    root = logging.getLogger()
    root.setLevel(level.upper())
    # Avoid duplicate handlers when create_app / reload runs twice.
    if not root.handlers:
        logging.basicConfig(level=level.upper(), format=fmt)
    try:
        from logging.handlers import RotatingFileHandler

        log_dir = Path(__file__).resolve().parent / "logs"
        log_dir.mkdir(parents=True, exist_ok=True)
        log_path = log_dir / "sonora-backend.log"
        already = any(
            isinstance(h, RotatingFileHandler)
            and getattr(h, "baseFilename", "").endswith("sonora-backend.log")
            for h in root.handlers
        )
        if not already:
            fh = RotatingFileHandler(
                log_path,
                maxBytes=2_000_000,
                backupCount=3,
                encoding="utf-8",
            )
            fh.setFormatter(logging.Formatter(fmt))
            fh.setLevel(level.upper())
            root.addHandler(fh)
            logging.getLogger(__name__).info("File logging → %s", log_path)
    except Exception:  # noqa: BLE001
        logging.getLogger(__name__).warning(
            "Could not open backend file log", exc_info=True
        )


def _mount_frontend(app: FastAPI, dist_dir: Path) -> None:
    """Serve the built frontend at / when a Vite build exists.

    No-op in dev mode (no dist). Must be called AFTER the API routers so
    the catch-all static mount never shadows /api/*.
    """
    if not (dist_dir / "index.html").is_file():
        return
    from fastapi.staticfiles import StaticFiles

    app.mount("/", StaticFiles(directory=dist_dir, html=True), name="frontend")


def _warmup_active_engine(em: EngineManager) -> None:
    """Load the active engine; swallow + log any failure.

    Skips engines whose weights aren't downloaded yet so the user sees the
    Download button in the UI rather than a silent background download with
    no progress. Runs on a background thread so startup never blocks on it.
    """
    try:
        engine = em.active_engine
        if not engine.downloaded():
            log.info(
                "Skipping warm-up for %r: weights not in local cache. "
                "Use the Download button in the UI to pre-fetch them.",
                engine.name,
            )
            return
        em.ensure_active_loaded()
    except Exception:  # noqa: BLE001
        log.exception("Active engine failed to warm up; first use will retry.")


def _warmup_active_asr(asr: AsrEngineManager) -> None:
    """Load Whisper in the background so dictation isn't cold on first use."""
    try:
        asr.ensure_active_loaded()
    except Exception:  # noqa: BLE001
        log.exception("ASR warm-up failed; first dictation will retry.")


def _start_background_warmup(em: EngineManager) -> threading.Thread:
    """Start _warmup_active_engine on a daemon thread and return it."""
    t = threading.Thread(
        target=_warmup_active_engine,
        args=(em,),
        name="engine-warmup",
        daemon=True,
    )
    t.start()
    return t


def _start_background_asr_warmup(asr: AsrEngineManager) -> threading.Thread:
    t = threading.Thread(
        target=_warmup_active_asr,
        args=(asr,),
        name="asr-warmup",
        daemon=True,
    )
    t.start()
    return t


def _is_loopback(request: Request) -> bool:
    host = (request.client.host if request.client else "") or ""
    return host in {"127.0.0.1", "::1", "localhost"}


def _extract_api_key(request: Request) -> str | None:
    header = request.headers.get("x-api-key")
    if header and header.strip():
        return header.strip()
    auth = request.headers.get("authorization") or ""
    if auth.lower().startswith("bearer "):
        token = auth[7:].strip()
        return token or None
    return None


def _key_matches(provided: str, expected: str) -> bool:
    import hmac

    return hmac.compare_digest(
        provided.encode("utf-8"),
        expected.encode("utf-8"),
    )


def create_app(settings: Settings | None = None) -> FastAPI:
    settings = settings or get_settings()
    # Re-configure HF cache from the resolved settings.models_dir so a
    # .env override (MODELS_DIR=...) or a test override actually wins.
    # Idempotent: safe to call twice.
    _configure_hf_cache(settings.models_dir)
    _configure_logging(settings.log_level)

    @asynccontextmanager
    async def lifespan(app: FastAPI) -> AsyncIterator[None]:
        em: EngineManager = app.state.engine_manager
        asr_m: AsrEngineManager = app.state.asr_manager
        warmup = _start_background_warmup(em)
        asr_warmup = _start_background_asr_warmup(asr_m)
        try:
            yield
        finally:
            # Give an in-flight warm-up a moment to settle so we don't unload
            # mid-load; if it's hung, proceed anyway (daemon thread).
            warmup.join(timeout=2.0)
            asr_warmup.join(timeout=2.0)
            for engine in em.list_engines():
                try:
                    engine.unload()
                except Exception:  # noqa: BLE001
                    log.exception("Engine unload failed for %s", engine.name)
            try:
                asr_m.active_engine.unload()
            except Exception:  # noqa: BLE001
                log.exception("ASR unload failed")

    api_access = ensure_api_key(load_api_access())

    docs_url = "/docs" if api_access.docs_enabled else None
    redoc_url = "/redoc" if api_access.docs_enabled else None
    openapi_url = "/openapi.json" if api_access.docs_enabled else None

    app = FastAPI(
        title="Sonora Local API",
        description=(
            "Local TTS + STT HTTP API for Sonora. Use from other apps, scripts, "
            "or AI agents. Authenticate with `X-API-Key` or `Authorization: Bearer` "
            "when API key protection is enabled."
        ),
        version=get_version(),
        lifespan=lifespan,
        docs_url=docs_url,
        redoc_url=redoc_url,
        openapi_url=openapi_url,
    )

    cors_origins = list(api_access.cors_origins) or ["*"]
    # CORS — permissive by default for local Tauri/Vite UI. allow_private_network
    # is required so Chromium Private Network Access preflights succeed.
    app.add_middleware(
        CORSMiddleware,
        allow_origins=cors_origins,
        allow_credentials=False,
        allow_methods=["*"],
        allow_headers=["*"],
        allow_private_network=True,
        expose_headers=[
            "X-Sample-Rate",
            "X-Inference-Ms",
            "X-Audio-Duration-Sec",
            "X-Cache",
            "X-Cache-Hash",
            "X-Engine",
        ],
    )

    @app.middleware("http")
    async def api_key_guard(request: Request, call_next):
        cfg = getattr(request.app.state, "api_access", None)
        if cfg is None or not cfg.require_api_key or not cfg.api_key:
            return await call_next(request)

        path = request.url.path or ""
        # Always allow CORS preflight + health probe.
        if request.method == "OPTIONS" or path == "/api/health":
            return await call_next(request)
        # Public OpenAPI docs when enabled.
        if cfg.docs_enabled and path in {"/docs", "/redoc", "/openapi.json"}:
            return await call_next(request)
        # Access discovery endpoints from loopback without a key.
        if path.startswith("/api/access") and _is_loopback(request):
            return await call_next(request)

        if cfg.allow_loopback_without_key and _is_loopback(request):
            return await call_next(request)

        provided = _extract_api_key(request)
        if not provided or not _key_matches(provided, cfg.api_key):
            return JSONResponse(
                status_code=401,
                content={
                    "detail": "Invalid or missing API key. Send X-API-Key or Authorization: Bearer.",
                    "code": "unauthorized",
                },
                headers={"WWW-Authenticate": "Bearer"},
            )
        return await call_next(request)

    # ---- state singletons
    app.state.api_access = api_access
    voice_registry = VoiceRegistry(
        voices_dir=settings.voices_dir,
        uploads_dir=settings.uploads_dir,
        voice_samples_dir=settings.voice_samples_dir,
        voice_avatars_dir=settings.voice_avatars_dir,
    )
    synth_cache = SynthCache(
        cache_dir=settings.cache_dir,
        enabled=settings.cache_enabled,
        max_entries=settings.cache_max_entries,
    )
    join_cache = JoinCache(synth_cache)

    engine_manager = EngineManager(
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
        xtts_model_id=settings.xtts_model_id,
        xtts_default_language_id=settings.xtts_default_language_id,
    )

    # Wire each engine's built-in voice catalog into the registry so
    # /api/voices returns a single merged list tagged with `engine`.
    for engine in engine_manager.list_engines():
        try:
            voices = engine.available_voices()
        except Exception:  # noqa: BLE001
            log.exception("Engine %s failed to list built-in voices", engine.name)
            voices = []
        if voices:
            voice_registry.register_engine_voices(engine.name, voices)

    # One gate for every GPU consumer: TTS synthesis and ASR transcription
    # serialize onto a single worker thread so they never contend for VRAM.
    gpu_gate = GpuGate(settings.synth_timeout_s)

    synth_service = SynthService(
        engine_manager=engine_manager,
        voice_registry=voice_registry,
        max_text_chars=settings.max_text_chars,
        synth_timeout_s=settings.synth_timeout_s,
        default_cfg_scale=settings.default_cfg_scale,
        cache=synth_cache,
        gate=gpu_gate,
    )

    # Speech-to-text. Multi-model registry (AsrEngineManager); weights load
    # lazily on first transcription. Deliberately absent from TTS EngineManager.
    asr_manager = AsrEngineManager(
        device_request=settings.device,
        state_dir=BACKEND_ROOT,
        default_name=settings.asr_default_engine,
    )
    asr_service = AsrService(
        manager=asr_manager,
        gate=gpu_gate,
        cache=AsrCache(settings.cache_dir / "asr", enabled=settings.cache_enabled),
        max_upload_mb=settings.asr_max_upload_mb,
        max_duration_sec=settings.asr_max_duration_sec,
        timeout_s=settings.asr_timeout_s,
    )

    # Keep the ModelManager around for direct introspection (the
    # VibeVoiceEngine owns one). It's also exposed via /api/health
    # for the device/dtype fields.
    vibevoice_engine = engine_manager.get_engine("vibevoice")
    model_manager = getattr(vibevoice_engine, "_model_manager", None)

    app.state.settings = settings
    app.state.engine_manager = engine_manager
    app.state.model_manager = model_manager  # legacy field, may be None
    app.state.voice_registry = voice_registry
    app.state.synth_cache = synth_cache
    app.state.join_cache = join_cache
    app.state.synth_service = synth_service
    app.state.gpu_gate = gpu_gate
    app.state.asr_service = asr_service
    app.state.asr_manager = asr_manager
    app.state.engine_installers = {
        "chatterbox": ChatterboxInstaller(),
        "omnivoice": EngineEnvInstaller("install-omnivoice"),
        "voxcpm": EngineEnvInstaller("install-voxcpm"),
        "qwen": EngineEnvInstaller("install-qwen"),
        "xtts": EngineEnvInstaller("install-xtts"),
    }
    app.state.model_downloader = ModelDownloader()
    # asr_service so Whisper's weights are deletable too — it's absent from
    # EngineManager, but it still must be unloaded before its files are removed.
    # Pass downloader so Delete can cancel an in-flight download and release locks.
    app.state.model_deleter = ModelDeleter(
        em=engine_manager,
        asr_service=asr_service,
        downloader=app.state.model_downloader,
    )
    app.state.engine_uninstallers = {
        "chatterbox": EngineEnvUninstaller("chatterbox", em=engine_manager),
        "omnivoice": EngineEnvUninstaller("omnivoice", em=engine_manager),
        "voxcpm": EngineEnvUninstaller("voxcpm", em=engine_manager),
        "qwen": EngineEnvUninstaller("qwen", em=engine_manager),
        "xtts": EngineEnvUninstaller("xtts", em=engine_manager),
    }
    # ---- routers
    app.include_router(health_router)
    app.include_router(access_router)
    app.include_router(engines_router)
    app.include_router(voices_router)
    app.include_router(synthesize_router)
    app.include_router(download_router)
    app.include_router(cache_router)
    app.include_router(stream_router)
    app.include_router(system_router)
    app.include_router(asr_router)

    # ---- static frontend (prod mode only; no-op if frontend/dist is absent)
    _frontend_dist = Path(__file__).resolve().parent.parent / "frontend" / "dist"
    _mount_frontend(app, _frontend_dist)

    # ---- exception handlers
    @app.exception_handler(BackendError)
    async def backend_error_handler(_: Request, exc: BackendError) -> JSONResponse:
        return JSONResponse(
            status_code=exc.http_status,
            content={"detail": exc.message, "code": exc.code},
        )

    @app.exception_handler(Exception)
    async def unhandled_exception_handler(request: Request, exc: Exception) -> JSONResponse:
        import traceback
        log.error(
            "Unhandled exception in %s %s:\n%s",
            request.method,
            request.url.path,
            traceback.format_exc(),
        )
        return JSONResponse(
            status_code=500,
            content={
                "detail": f"{type(exc).__name__}: {exc}",
                "code": "internal_error",
            },
        )

    return app


# Module-level instance for `uvicorn backend.app:app`
app = create_app()
