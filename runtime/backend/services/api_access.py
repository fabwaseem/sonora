"""Persistent API access settings for external clients."""

from __future__ import annotations

import json
import logging
import secrets
from dataclasses import asdict, dataclass, field
from pathlib import Path
from typing import Any

from ..config import BACKEND_ROOT

log = logging.getLogger(__name__)

ACCESS_PATH = BACKEND_ROOT / "api_access.json"


@dataclass
class ApiAccessConfig:
    """Controls how external apps talk to the local Sonora API."""

    # When True, non-loopback callers must send X-API-Key / Bearer.
    require_api_key: bool = False
    # Shared secret. Empty until generated / rotated.
    api_key: str = ""
    # Desktop UI on 127.0.0.1 can call without a key (still recommended to send it).
    allow_loopback_without_key: bool = True
    # CORS allow list. ["*"] = any origin.
    cors_origins: list[str] = field(default_factory=lambda: ["*"])
    # Expose /docs, /redoc, /openapi.json
    docs_enabled: bool = True

    def public_dict(self, *, include_key: bool = False) -> dict[str, Any]:
        data = {
            "require_api_key": self.require_api_key,
            "has_api_key": bool(self.api_key),
            "allow_loopback_without_key": self.allow_loopback_without_key,
            "cors_origins": list(self.cors_origins),
            "docs_enabled": self.docs_enabled,
        }
        if include_key:
            data["api_key"] = self.api_key
        return data


def generate_api_key() -> str:
    return f"sk_sonora_{secrets.token_urlsafe(32)}"


def load_api_access(path: Path | None = None) -> ApiAccessConfig:
    p = path or ACCESS_PATH
    if not p.is_file():
        return ApiAccessConfig()
    try:
        raw = json.loads(p.read_text(encoding="utf-8"))
        if not isinstance(raw, dict):
            return ApiAccessConfig()
        origins = raw.get("cors_origins", ["*"])
        if isinstance(origins, str):
            origins = [o.strip() for o in origins.split(",") if o.strip()] or ["*"]
        if not isinstance(origins, list):
            origins = ["*"]
        return ApiAccessConfig(
            require_api_key=bool(raw.get("require_api_key", False)),
            api_key=str(raw.get("api_key") or ""),
            allow_loopback_without_key=bool(
                raw.get("allow_loopback_without_key", True)
            ),
            cors_origins=[str(o) for o in origins if str(o).strip()],
            docs_enabled=bool(raw.get("docs_enabled", True)),
        )
    except Exception:  # noqa: BLE001
        log.exception("Failed to load API access settings from %s", p)
        return ApiAccessConfig()


def save_api_access(cfg: ApiAccessConfig, path: Path | None = None) -> None:
    p = path or ACCESS_PATH
    p.parent.mkdir(parents=True, exist_ok=True)
    payload = asdict(cfg)
    tmp = p.with_suffix(".tmp")
    tmp.write_text(json.dumps(payload, indent=2), encoding="utf-8")
    tmp.replace(p)


def ensure_api_key(cfg: ApiAccessConfig) -> ApiAccessConfig:
    """Ensure a key exists so the Settings → API tab can share it."""
    if not cfg.api_key:
        cfg.api_key = generate_api_key()
        save_api_access(cfg)
    return cfg
