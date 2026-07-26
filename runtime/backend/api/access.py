"""API access settings + public route catalog for external clients."""

from __future__ import annotations

from typing import Any

from fastapi import APIRouter, Depends, HTTPException, Request
from pydantic import BaseModel

from ..services.api_access import (
    ApiAccessConfig,
    ensure_api_key,
    generate_api_key,
    save_api_access,
)
from .deps import get_api_access

router = APIRouter(tags=["access"])


class ApiAccessUpdate(BaseModel):
    require_api_key: bool | None = None
    allow_loopback_without_key: bool | None = None
    cors_origins: list[str] | None = None
    docs_enabled: bool | None = None
    # When set (including empty string), replaces the key. Prefer /rotate-key.
    api_key: str | None = None


class ApiAccessResponse(BaseModel):
    require_api_key: bool
    has_api_key: bool
    allow_loopback_without_key: bool
    cors_origins: list[str]
    docs_enabled: bool
    api_key: str | None = None
    base_url: str
    docs_url: str | None = None
    openapi_url: str | None = None


class RouteExample(BaseModel):
    title: str
    method: str
    path: str
    description: str
    curl: str
    body: dict[str, Any] | None = None


class RouteGroup(BaseModel):
    id: str
    label: str
    description: str
    routes: list[dict[str, str]]


def _client_is_loopback(request: Request) -> bool:
    host = (request.client.host if request.client else "") or ""
    return host in {"127.0.0.1", "::1", "localhost"}


def _base_url(request: Request) -> str:
    # Prefer Host header so LAN clients see their reachability host.
    host = request.headers.get("host") or "127.0.0.1:8880"
    scheme = request.headers.get("x-forwarded-proto") or request.url.scheme or "http"
    return f"{scheme}://{host}".rstrip("/")


def _can_see_key(request: Request, cfg: ApiAccessConfig) -> bool:
    if _client_is_loopback(request):
        return True
    # Authenticated remote callers may read the key only if they already have it
    # (they wouldn't learn anything new). Still useful for sync.
    provided = _extract_key(request)
    return bool(cfg.api_key and provided and secrets_equal(provided, cfg.api_key))


def _extract_key(request: Request) -> str | None:
    header = request.headers.get("x-api-key")
    if header and header.strip():
        return header.strip()
    auth = request.headers.get("authorization") or ""
    if auth.lower().startswith("bearer "):
        return auth[7:].strip() or None
    return None


def secrets_equal(a: str, b: str) -> bool:
    import hmac

    return hmac.compare_digest(a.encode("utf-8"), b.encode("utf-8"))


def build_catalog(base_url: str) -> list[RouteGroup]:
    api = f"{base_url}/api"
    return [
        RouteGroup(
            id="health",
            label="Health & config",
            description="Liveness and server configuration.",
            routes=[
                {"method": "GET", "path": "/api/health", "summary": "Health probe"},
                {"method": "GET", "path": "/api/config", "summary": "Runtime config + engines"},
                {"method": "GET", "path": "/api/system/stats", "summary": "CPU / RAM / VRAM"},
                {"method": "GET", "path": "/api/access", "summary": "API access settings"},
                {"method": "PUT", "path": "/api/access", "summary": "Update API access settings"},
                {
                    "method": "POST",
                    "path": "/api/access/rotate-key",
                    "summary": "Rotate API key",
                },
                {
                    "method": "GET",
                    "path": "/api/access/catalog",
                    "summary": "Full route catalog",
                },
            ],
        ),
        RouteGroup(
            id="tts",
            label="Text to speech",
            description="Synthesize speech with the active (or requested) engine.",
            routes=[
                {
                    "method": "POST",
                    "path": "/api/synthesize",
                    "summary": "Generate WAV (or base64 JSON)",
                },
                {
                    "method": "POST",
                    "path": "/api/synthesize/cancel",
                    "summary": "Cancel in-flight synthesis",
                },
                {
                    "method": "POST",
                    "path": "/api/download",
                    "summary": "Join multi-segment podcast WAV",
                },
                {
                    "method": "WS",
                    "path": "/api/stream",
                    "summary": "Streaming TTS (WebSocket)",
                },
            ],
        ),
        RouteGroup(
            id="stt",
            label="Speech to text",
            description="Transcribe audio/video and dictate.",
            routes=[
                {"method": "GET", "path": "/api/asr/status", "summary": "Active STT model"},
                {"method": "GET", "path": "/api/asr/engines", "summary": "List STT models"},
                {
                    "method": "POST",
                    "path": "/api/asr/activate",
                    "summary": "Switch STT model",
                },
                {"method": "POST", "path": "/api/asr/warmup", "summary": "Preload STT model"},
                {
                    "method": "POST",
                    "path": "/api/asr/transcribe",
                    "summary": "Transcribe file or take",
                },
                {
                    "method": "POST",
                    "path": "/api/asr/dictate",
                    "summary": "Short dictation clip",
                },
                {
                    "method": "POST",
                    "path": "/api/asr/dictate/stream",
                    "summary": "Streaming dictation partials (SSE)",
                },
                {
                    "method": "POST",
                    "path": "/api/asr/dictate/cleanup",
                    "summary": "LLM polish sealed dictation (Ollama)",
                },
                {
                    "method": "POST",
                    "path": "/api/asr/transcribe/cancel",
                    "summary": "Cancel transcription",
                },
            ],
        ),
        RouteGroup(
            id="engines",
            label="TTS engines",
            description="List, activate, download, and remove voice engines.",
            routes=[
                {"method": "GET", "path": "/api/engines", "summary": "List TTS engines"},
                {
                    "method": "POST",
                    "path": "/api/engines/activate",
                    "summary": "Activate engine",
                },
                {
                    "method": "POST",
                    "path": "/api/engines/{name}/load",
                    "summary": "Load engine into memory",
                },
                {
                    "method": "GET|POST",
                    "path": "/api/engines/{name}/download",
                    "summary": "Download weights / status",
                },
                {
                    "method": "POST",
                    "path": "/api/engines/{name}/download/cancel",
                    "summary": "Cancel download",
                },
                {
                    "method": "GET|POST",
                    "path": "/api/engines/{name}/install",
                    "summary": "Install engine env",
                },
                {
                    "method": "GET|POST",
                    "path": "/api/engines/{name}/delete-weights",
                    "summary": "Delete model weights",
                },
                {
                    "method": "GET|POST",
                    "path": "/api/engines/{name}/uninstall",
                    "summary": "Uninstall engine env",
                },
            ],
        ),
        RouteGroup(
            id="voices",
            label="Voices",
            description="Built-in and uploaded voice library.",
            routes=[
                {"method": "GET", "path": "/api/voices", "summary": "List voices"},
                {"method": "POST", "path": "/api/voices/upload", "summary": "Upload voice"},
                {
                    "method": "GET",
                    "path": "/api/voices/export",
                    "summary": "Export voices zip",
                },
                {
                    "method": "GET",
                    "path": "/api/voices/{id}/audio",
                    "summary": "Voice sample audio",
                },
                {
                    "method": "GET|POST|DELETE",
                    "path": "/api/voices/{id}/avatar",
                    "summary": "Voice avatar",
                },
                {
                    "method": "POST",
                    "path": "/api/voices/{id}/meta",
                    "summary": "Update voice metadata",
                },
                {
                    "method": "POST",
                    "path": "/api/voices/{id}/transcribe",
                    "summary": "Transcribe reference clip",
                },
                {"method": "DELETE", "path": "/api/voices/{id}", "summary": "Delete voice"},
            ],
        ),
        RouteGroup(
            id="cache",
            label="Cache",
            description="Generated take cache.",
            routes=[
                {"method": "GET", "path": "/api/cache", "summary": "List cache entries"},
                {
                    "method": "GET",
                    "path": "/api/cache/{hash}/audio",
                    "summary": "Cached audio",
                },
                {
                    "method": "DELETE",
                    "path": "/api/cache/{hash}",
                    "summary": "Delete one entry",
                },
                {"method": "DELETE", "path": "/api/cache", "summary": "Clear all cache"},
                {
                    "method": "POST",
                    "path": "/api/cache/folder",
                    "summary": "Open cache folder",
                },
            ],
        ),
        RouteGroup(
            id="docs",
            label="Interactive docs",
            description="Auto-generated OpenAPI when docs are enabled.",
            routes=[
                {"method": "GET", "path": "/docs", "summary": f"Swagger UI → {base_url}/docs"},
                {"method": "GET", "path": "/redoc", "summary": f"ReDoc → {base_url}/redoc"},
                {
                    "method": "GET",
                    "path": "/openapi.json",
                    "summary": f"OpenAPI schema → {base_url}/openapi.json",
                },
            ],
        ),
    ]


def build_examples(base_url: str, api_key: str | None) -> list[RouteExample]:
    key = api_key or "YOUR_API_KEY"
    auth = f'-H "X-API-Key: {key}"'
    api = f"{base_url}/api"
    return [
        RouteExample(
            title="Health check",
            method="GET",
            path="/api/health",
            description="No auth required. Use this to verify the server is up.",
            curl=f'curl -s "{api}/health"',
        ),
        RouteExample(
            title="Synthesize speech (WAV)",
            method="POST",
            path="/api/synthesize",
            description="Generate audio with the active TTS engine. Save as .wav.",
            body={
                "text": "Hello from Sonora.",
                "speakers": [{"name": "Speaker 1", "voice": "af_heart"}],
                "engine": "kokoro",
            },
            curl=(
                f'curl -s -X POST "{api}/synthesize" \\\n'
                f"  {auth} \\\n"
                f'  -H "Content-Type: application/json" \\\n'
                f"  -d '{{\"text\":\"Hello from Sonora.\",\"speakers\":[{{\"name\":\"Speaker 1\",\"voice\":\"af_heart\"}}],\"engine\":\"kokoro\"}}' \\\n"
                f'  --output speech.wav'
            ),
        ),
        RouteExample(
            title="Synthesize as base64 JSON",
            method="POST",
            path="/api/synthesize?response_format=base64",
            description="Same as synthesize, but returns JSON with base64 audio.",
            curl=(
                f'curl -s -X POST "{api}/synthesize?response_format=base64" \\\n'
                f"  {auth} \\\n"
                f'  -H "Content-Type: application/json" \\\n'
                f"  -d '{{\"text\":\"Hello\",\"speakers\":[{{\"name\":\"Speaker 1\",\"voice\":\"af_heart\"}}]}}'"
            ),
        ),
        RouteExample(
            title="List voices",
            method="GET",
            path="/api/voices",
            description="All built-in and uploaded voices.",
            curl=f'curl -s "{api}/voices" \\\n  {auth}',
        ),
        RouteExample(
            title="Transcribe audio file",
            method="POST",
            path="/api/asr/transcribe",
            description="Upload an audio or video file for speech-to-text.",
            curl=(
                f'curl -s -X POST "{api}/asr/transcribe" \\\n'
                f"  {auth} \\\n"
                f'  -F "file=@recording.wav" \\\n'
                f'  -F "language=en" \\\n'
                f'  -F "timestamps=true" \\\n'
                f'  -F "diarize=true"'
            ),
        ),
        RouteExample(
            title="Dictate short clip",
            method="POST",
            path="/api/asr/dictate",
            description="Optimized for short dictation bursts.",
            curl=(
                f'curl -s -X POST "{api}/asr/dictate" \\\n'
                f"  {auth} \\\n"
                f'  -F "file=@clip.wav" \\\n'
                f'  -F "language=en"'
            ),
        ),
        RouteExample(
            title="Stream dictation partials",
            method="POST",
            path="/api/asr/dictate/stream",
            description="SSE token/prefix partials for live overlay updates.",
            curl=(
                f'curl -s -N -X POST "{api}/asr/dictate/stream" \\\n'
                f"  {auth} \\\n"
                f'  -H "Accept: text/event-stream" \\\n'
                f'  -F "file=@clip.wav" \\\n'
                f'  -F "language=en"'
            ),
        ),
        RouteExample(
            title="Activate STT model",
            method="POST",
            path="/api/asr/activate",
            description="Switch the active Whisper model.",
            body={"name": "whisper-turbo"},
            curl=(
                f'curl -s -X POST "{api}/asr/activate" \\\n'
                f"  {auth} \\\n"
                f'  -H "Content-Type: application/json" \\\n'
                f"  -d '{{\"name\":\"whisper-turbo\"}}'"
            ),
        ),
        RouteExample(
            title="Activate TTS engine",
            method="POST",
            path="/api/engines/activate",
            description="Switch the active voice engine.",
            body={"name": "kokoro"},
            curl=(
                f'curl -s -X POST "{api}/engines/activate" \\\n'
                f"  {auth} \\\n"
                f'  -H "Content-Type: application/json" \\\n'
                f"  -d '{{\"name\":\"kokoro\"}}'"
            ),
        ),
    ]


@router.get("/api/access", response_model=ApiAccessResponse)
def get_access(
    request: Request,
    cfg: ApiAccessConfig = Depends(get_api_access),
) -> ApiAccessResponse:
    base = _base_url(request)
    include_key = _can_see_key(request, cfg)
    return ApiAccessResponse(
        require_api_key=cfg.require_api_key,
        has_api_key=bool(cfg.api_key),
        allow_loopback_without_key=cfg.allow_loopback_without_key,
        cors_origins=list(cfg.cors_origins),
        docs_enabled=cfg.docs_enabled,
        api_key=cfg.api_key if include_key else None,
        base_url=base,
        docs_url=f"{base}/docs" if cfg.docs_enabled else None,
        openapi_url=f"{base}/openapi.json" if cfg.docs_enabled else None,
    )


@router.put("/api/access", response_model=ApiAccessResponse)
def update_access(
    body: ApiAccessUpdate,
    request: Request,
    cfg: ApiAccessConfig = Depends(get_api_access),
) -> ApiAccessResponse:
    # Updating access requires auth when a key is already required,
    # unless the caller is loopback (desktop settings).
    if cfg.require_api_key and cfg.api_key and not _client_is_loopback(request):
        provided = _extract_key(request)
        if not provided or not secrets_equal(provided, cfg.api_key):
            raise HTTPException(status_code=401, detail="Invalid or missing API key")

    if body.require_api_key is not None:
        cfg.require_api_key = body.require_api_key
    if body.allow_loopback_without_key is not None:
        cfg.allow_loopback_without_key = body.allow_loopback_without_key
    if body.cors_origins is not None:
        cleaned = [o.strip() for o in body.cors_origins if o and o.strip()]
        cfg.cors_origins = cleaned or ["*"]
    if body.docs_enabled is not None:
        cfg.docs_enabled = body.docs_enabled
    if body.api_key is not None:
        cfg.api_key = body.api_key.strip()

    cfg = ensure_api_key(cfg)
    save_api_access(cfg)
    request.app.state.api_access = cfg

    base = _base_url(request)
    return ApiAccessResponse(
        require_api_key=cfg.require_api_key,
        has_api_key=bool(cfg.api_key),
        allow_loopback_without_key=cfg.allow_loopback_without_key,
        cors_origins=list(cfg.cors_origins),
        docs_enabled=cfg.docs_enabled,
        api_key=cfg.api_key if _can_see_key(request, cfg) else None,
        base_url=base,
        docs_url=f"{base}/docs" if cfg.docs_enabled else None,
        openapi_url=f"{base}/openapi.json" if cfg.docs_enabled else None,
    )


@router.post("/api/access/rotate-key", response_model=ApiAccessResponse)
def rotate_key(
    request: Request,
    cfg: ApiAccessConfig = Depends(get_api_access),
) -> ApiAccessResponse:
    if cfg.require_api_key and cfg.api_key and not _client_is_loopback(request):
        provided = _extract_key(request)
        if not provided or not secrets_equal(provided, cfg.api_key):
            raise HTTPException(status_code=401, detail="Invalid or missing API key")

    cfg.api_key = generate_api_key()
    save_api_access(cfg)
    request.app.state.api_access = cfg

    base = _base_url(request)
    return ApiAccessResponse(
        require_api_key=cfg.require_api_key,
        has_api_key=True,
        allow_loopback_without_key=cfg.allow_loopback_without_key,
        cors_origins=list(cfg.cors_origins),
        docs_enabled=cfg.docs_enabled,
        api_key=cfg.api_key if _can_see_key(request, cfg) else None,
        base_url=base,
        docs_url=f"{base}/docs" if cfg.docs_enabled else None,
        openapi_url=f"{base}/openapi.json" if cfg.docs_enabled else None,
    )


@router.get("/api/access/catalog")
def catalog(request: Request) -> dict[str, Any]:
    base = _base_url(request)
    cfg: ApiAccessConfig = request.app.state.api_access
    key = cfg.api_key if _can_see_key(request, cfg) else None
    return {
        "base_url": base,
        "groups": [g.model_dump() for g in build_catalog(base)],
        "examples": [e.model_dump() for e in build_examples(base, key)],
    }
