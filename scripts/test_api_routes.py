#!/usr/bin/env python3
"""Hit every Sonora local API route and write results under api_results/.

Destructive POSTs (delete weights / uninstall / delete voice / clear cache)
are probed with GET where available, and POST is skipped unless
SONORA_API_ALLOW_DESTRUCTIVE=1.
"""

from __future__ import annotations

import base64
import json
import os
import sys
import time
import wave
from datetime import datetime, timezone
from io import BytesIO
from pathlib import Path
from typing import Any
from urllib.error import HTTPError, URLError
from urllib.request import Request, urlopen

ROOT = Path(__file__).resolve().parents[1]
OUT = ROOT / "api_results"
BASE = os.environ.get("SONORA_API_BASE", "http://127.0.0.1:8880").rstrip("/")
ALLOW_DESTRUCTIVE = os.environ.get("SONORA_API_ALLOW_DESTRUCTIVE", "").strip() in {
    "1",
    "true",
    "yes",
}

ACCESS_FILE = ROOT / "runtime" / "backend" / "api_access.json"


def load_api_key() -> str | None:
    env = os.environ.get("SONORA_API_KEY", "").strip()
    if env:
        return env
    if ACCESS_FILE.is_file():
        try:
            data = json.loads(ACCESS_FILE.read_text(encoding="utf-8"))
            key = str(data.get("api_key") or "").strip()
            return key or None
        except Exception:
            return None
    return None


API_KEY = load_api_key()


def auth_headers() -> dict[str, str]:
    if not API_KEY:
        return {}
    return {
        "X-API-Key": API_KEY,
        "Authorization": f"Bearer {API_KEY}",
    }


def slug(method: str, path: str) -> str:
    safe = path.strip("/").replace("/", "__").replace("{", "").replace("}", "")
    safe = "".join(c if c.isalnum() or c in "._-" else "_" for c in safe)
    return f"{method.upper()}__{safe or 'root'}"


def write_result(
    *,
    method: str,
    path: str,
    status: int | None,
    ok: bool,
    elapsed_ms: float,
    body: Any,
    note: str = "",
    content_type: str = "",
    skipped: bool = False,
) -> dict[str, Any]:
    OUT.mkdir(parents=True, exist_ok=True)
    name = slug(method, path)
    payload = {
        "method": method.upper(),
        "path": path,
        "url": f"{BASE}{path}" if path.startswith("/") else path,
        "status": status,
        "ok": ok,
        "skipped": skipped,
        "elapsed_ms": round(elapsed_ms, 2),
        "content_type": content_type,
        "note": note,
        "tested_at": datetime.now(timezone.utc).isoformat(),
        "body": body,
    }
    # Binary responses get a side file; body becomes metadata.
    out_path = OUT / f"{name}.json"
    out_path.write_text(json.dumps(payload, indent=2, ensure_ascii=False), encoding="utf-8")
    return payload


def request(
    method: str,
    path: str,
    *,
    body: bytes | None = None,
    headers: dict[str, str] | None = None,
    timeout: float = 120,
    note: str = "",
    expect: set[int] | None = None,
) -> dict[str, Any]:
    url = f"{BASE}{path}"
    hdrs = {"Accept": "*/*", **auth_headers()}
    if headers:
        hdrs.update(headers)
    req = Request(url, data=body, headers=hdrs, method=method.upper())
    t0 = time.perf_counter()
    try:
        with urlopen(req, timeout=timeout) as res:
            raw = res.read()
            elapsed = (time.perf_counter() - t0) * 1000
            ctype = res.headers.get("Content-Type", "")
            parsed: Any
            bin_name = None
            if "application/json" in ctype or (
                raw[:1] in (b"{", b"[") and "audio" not in ctype and "zip" not in ctype
            ):
                try:
                    parsed = json.loads(raw.decode("utf-8"))
                except Exception:
                    parsed = raw.decode("utf-8", errors="replace")[:8000]
            elif ctype.startswith("audio/") or "octet-stream" in ctype or "zip" in ctype:
                ext = ".wav" if "wav" in ctype or path.endswith("/audio") else ".bin"
                if "zip" in ctype:
                    ext = ".zip"
                bin_name = f"{slug(method, path)}{ext}"
                (OUT / bin_name).write_bytes(raw)
                parsed = {
                    "binary_file": bin_name,
                    "bytes": len(raw),
                    "preview_hex": raw[:32].hex(),
                }
            elif ctype.startswith("text/html"):
                parsed = {
                    "html_bytes": len(raw),
                    "preview": raw[:500].decode("utf-8", errors="replace"),
                }
            else:
                text = raw.decode("utf-8", errors="replace")
                parsed = text[:8000] if text else {"bytes": len(raw)}
            ok = (
                res.status in expect
                if expect is not None
                else 200 <= res.status < 400
            )
            return write_result(
                method=method,
                path=path,
                status=res.status,
                ok=ok,
                elapsed_ms=elapsed,
                body=parsed,
                note=note,
                content_type=ctype,
            )
    except HTTPError as e:
        elapsed = (time.perf_counter() - t0) * 1000
        raw = e.read() if hasattr(e, "read") else b""
        try:
            parsed = json.loads(raw.decode("utf-8"))
        except Exception:
            parsed = raw.decode("utf-8", errors="replace")[:4000] or str(e)
        ok = e.code in expect if expect is not None else False
        return write_result(
            method=method,
            path=path,
            status=e.code,
            ok=ok,
            elapsed_ms=elapsed,
            body=parsed,
            note=note or str(e.reason),
            content_type=e.headers.get("Content-Type", "") if e.headers else "",
        )
    except Exception as e:  # noqa: BLE001
        elapsed = (time.perf_counter() - t0) * 1000
        return write_result(
            method=method,
            path=path,
            status=None,
            ok=False,
            elapsed_ms=elapsed,
            body={"error": str(e)},
            note=note,
        )


def skip(method: str, path: str, reason: str) -> dict[str, Any]:
    return write_result(
        method=method,
        path=path,
        status=None,
        ok=False,
        elapsed_ms=0,
        body=None,
        note=reason,
        skipped=True,
    )


def make_silence_wav(seconds: float = 0.6, rate: int = 16000) -> bytes:
    n = int(rate * seconds)
    buf = BytesIO()
    with wave.open(buf, "wb") as w:
        w.setnchannels(1)
        w.setsampwidth(2)
        w.setframerate(rate)
        w.writeframes(b"\x00\x00" * n)
    return buf.getvalue()


def make_tiny_jpeg(size: int = 64) -> bytes:
    """Return a small valid JPEG without requiring Pillow on the test runner."""
    del size
    return base64.b64decode(
        " /9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAAUDBAQEAwUEBAQFBQUGBwwIBwcHBw8LCwkMEQ8SEhEPERET"
        "FhwXExQaFRERGCEYGh0dHx8fExciJCIeJBweHx7/2wBDAQUFBQcGBw4ICA4eFBEUHh4eHh4eHh4eHh4e"
        "Hh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh7/wAARCABAAEADASIAAhEBAxEB/8QAH"
        "wAAAQUBAQEBAQEAAAAAAAAAAAECAwQFBgcICQoL/8QAtRAAAgEDAwIEAwUFBAQAAAF9AQIDAAQRBRIh"
        "MUEGE1FhByJxFDKBkaEII0KxwRVS0fAkM2JyggkKFhcYGRolJicoKSo0NTY3ODk6Q0RFRkdISUpTVFVW"
        "V1hZWmNkZWZnaGlqc3R1dnd4eXqDhIWGh4iJipKTlJWWl5iZmqKjpKWmp6ipqrKztLW2t7i5usLDxMXG"
        "x8jJytLT1NXW19jZ2uHi4+Tl5ufo6erx8vP09fb3+Pn6/8QAHwEAAwEBAQEBAQEBAQAAAAAAAAECAwQF"
        "BgcICQoL/8QAtREAAgECBAQDBAcFBAQAAQJ3AAECAxEEBSExBhJBUQdhcRMiMoEIFEKRobHBCSMzUvAV"
        "YnLRChYkNOEl8RcYGRomJygpKjU2Nzg5OkNERUZHSElKU1RVVldYWVpjZGVmZ2hpanN0dXZ3eHl6goOE"
        "hYaHiImKkpOUlZaXmJmaoqOkpaanqKmqsrO0tba3uLm6wsPExcbHyMnK0tPU1dbX2Nna4uPk5ebn6Onq"
        "8vP09fb3+Pn6/9oADAMBAAIRAxEAPwDwGiiitiQooooAKKKKACiiigAooooAKKKKACiiigAooooAKKKK"
        "ACiiigAooooAKKKKACiiigAooooAKKKKACiiigAooooAKKKKACiiigD/2Q==".replace(" ", "")
    )


def multipart(fields: dict[str, tuple[str | None, bytes, str | None]]) -> tuple[bytes, str]:
    boundary = f"----SonoraBoundary{int(time.time() * 1000)}"
    chunks: list[bytes] = []
    for name, (filename, data, ctype) in fields.items():
        chunks.append(f"--{boundary}\r\n".encode())
        if filename:
            chunks.append(
                (
                    f'Content-Disposition: form-data; name="{name}"; '
                    f'filename="{filename}"\r\n'
                ).encode()
            )
            chunks.append(f"Content-Type: {ctype or 'application/octet-stream'}\r\n\r\n".encode())
        else:
            chunks.append(f'Content-Disposition: form-data; name="{name}"\r\n\r\n'.encode())
        chunks.append(data)
        chunks.append(b"\r\n")
    chunks.append(f"--{boundary}--\r\n".encode())
    return b"".join(chunks), f"multipart/form-data; boundary={boundary}"


def main() -> int:
    OUT.mkdir(parents=True, exist_ok=True)
    # Clear previous run json/binaries but keep folder
    for p in OUT.iterdir():
        if p.is_file():
            p.unlink()

    results: list[dict[str, Any]] = []
    print(f"Base: {BASE}")
    print(f"Out:  {OUT}")
    print(f"Key:  {'yes' if API_KEY else 'no'}")
    print(f"Destructive POSTs: {'enabled' if ALLOW_DESTRUCTIVE else 'skipped'}")
    print()

    def run(*args: Any, **kwargs: Any) -> dict[str, Any]:
        r = request(*args, **kwargs)
        mark = "SKIP" if r.get("skipped") else ("OK  " if r.get("ok") else "FAIL")
        print(f"[{mark}] {r['method']:6} {r['path']}  -> {r.get('status')}  ({r['elapsed_ms']} ms)")
        results.append(r)
        return r

    # ---- health / access / system / docs ----
    run("GET", "/api/health")
    run("GET", "/api/config")
    run("GET", "/api/system/stats")
    run("GET", "/api/access")
    run("GET", "/api/access/catalog")
    run("GET", "/docs")
    run("GET", "/redoc")
    run("GET", "/openapi.json")

    # Soft PUT access (echo current non-secret flags)
    access_get = next((r for r in results if r["path"] == "/api/access" and r["method"] == "GET"), None)
    acc = access_get.get("body") if access_get and isinstance(access_get.get("body"), dict) else {}
    run(
        "PUT",
        "/api/access",
        body=json.dumps(
            {
                "docs_enabled": bool(acc.get("docs_enabled", True)),
                "allow_loopback_without_key": bool(
                    acc.get("allow_loopback_without_key", True)
                ),
            }
        ).encode(),
        headers={"Content-Type": "application/json"},
        note="non-destructive settings echo",
    )

    # ---- engines ----
    eng = run("GET", "/api/engines")
    engines = []
    if isinstance(eng.get("body"), dict):
        engines = eng["body"].get("engines") or []
    active_tts = None
    for e in engines:
        if e.get("active"):
            active_tts = e.get("name")
            break
    if not active_tts and engines:
        active_tts = engines[0].get("name")

    # Isolated-env engines expose install/uninstall; in-process ones return 400.
    installable = {"chatterbox", "omnivoice"}
    downloadable = {"vibevoice", "kokoro", "voxcpm", "qwen"}

    if active_tts:
        run(
            "POST",
            "/api/engines/activate",
            body=json.dumps({"name": active_tts}).encode(),
            headers={"Content-Type": "application/json"},
            note=f"re-activate {active_tts}",
        )
        run("POST", f"/api/engines/{active_tts}/load", note="load active engine")
        if active_tts in downloadable:
            run("GET", f"/api/engines/{active_tts}/download")
            run("GET", f"/api/engines/{active_tts}/delete-weights")
            run("POST", f"/api/engines/{active_tts}/download/cancel")
        else:
            run(
                "GET",
                f"/api/engines/{active_tts}/download",
                expect={400},
                note="not downloadable — expect 400",
            )
            run(
                "GET",
                f"/api/engines/{active_tts}/delete-weights",
                expect={400},
                note="not deletable — expect 400",
            )
        if active_tts in installable:
            run("GET", f"/api/engines/{active_tts}/install")
            run("GET", f"/api/engines/{active_tts}/uninstall")
        else:
            run(
                "GET",
                f"/api/engines/{active_tts}/install",
                expect={400},
                note="not installable — expect 400",
            )
            run(
                "GET",
                f"/api/engines/{active_tts}/uninstall",
                expect={400},
                note="no isolated env — expect 400",
            )
        # Also probe an installable engine's status endpoints when available
        for name in ("chatterbox", "omnivoice"):
            if name != active_tts and any(e.get("name") == name for e in engines):
                run("GET", f"/api/engines/{name}/install", note=f"{name} install status")
                run("GET", f"/api/engines/{name}/uninstall", note=f"{name} uninstall status")
                break
        if ALLOW_DESTRUCTIVE:
            run("POST", f"/api/engines/{active_tts}/download", note="may start download")
        else:
            results.append(
                skip(
                    "POST",
                    f"/api/engines/{active_tts}/download",
                    "skipped (may start large download); set SONORA_API_ALLOW_DESTRUCTIVE=1",
                )
            )
            print(f"[SKIP] POST   /api/engines/{active_tts}/download")
        for destructive in ("delete-weights", "uninstall", "install"):
            if ALLOW_DESTRUCTIVE:
                run("POST", f"/api/engines/{active_tts}/{destructive}")
            else:
                results.append(
                    skip(
                        "POST",
                        f"/api/engines/{active_tts}/{destructive}",
                        "destructive; set SONORA_API_ALLOW_DESTRUCTIVE=1",
                    )
                )
                print(f"[SKIP] POST   /api/engines/{active_tts}/{destructive}")
    else:
        results.append(skip("POST", "/api/engines/activate", "no engines listed"))
        print("[SKIP] POST   /api/engines/activate")

    # ---- voices ----
    voices_r = run("GET", "/api/voices")
    voices = []
    if isinstance(voices_r.get("body"), dict):
        voices = voices_r["body"].get("voices") or []
    voice_id = None
    meta_voice_id = None
    for v in voices:
        if not v.get("id"):
            continue
        if v.get("engine") == active_tts or (active_tts == "kokoro" and v.get("engine") == "kokoro"):
            voice_id = v["id"]
            break
    if not voice_id:
        for v in voices:
            if v.get("engine") in (None, "kokoro", active_tts) and v.get("id"):
                voice_id = v["id"]
                break
    if not voice_id and voices:
        voice_id = voices[0].get("id")
    for v in voices:
        # Meta updates need filesystem builtin or upload (not engine-catalog-only voices)
        if v.get("source") == "builtin" and v.get("engine") in (None, "vibevoice") and v.get("id"):
            meta_voice_id = v["id"]
            break

    run("GET", "/api/voices/export")
    if voice_id:
        run("GET", f"/api/voices/{voice_id}/audio")
        run("GET", f"/api/voices/{voice_id}/avatar")
        run(
            "POST",
            f"/api/voices/{voice_id}/transcribe",
            body=json.dumps({}).encode(),
            headers={"Content-Type": "application/json"},
            timeout=300,
        )
        if ALLOW_DESTRUCTIVE:
            run("DELETE", f"/api/voices/{voice_id}")
        else:
            results.append(
                skip("DELETE", f"/api/voices/{voice_id}", "destructive; skipped")
            )
            print(f"[SKIP] DELETE /api/voices/{voice_id}")
    else:
        for p in ("/audio", "/avatar", "/transcribe"):
            results.append(
                skip(
                    "GET" if p in ("/audio", "/avatar") else "POST",
                    f"/api/voices/{{id}}{p}",
                    "no voice id",
                )
            )
            print(f"[SKIP] ... /api/voices/{{id}}{p}")

    # upload a wav (>=1s required) as temp voice, then meta + avatar + delete
    wav = make_silence_wav(1.2)
    body, ctype = multipart(
        {
            "file": ("api_test_silence.wav", wav, "audio/wav"),
            "name": (None, b"API Test Silence", None),
            "gender": (None, b"nonbinary", None),
            "language": (None, b"en", None),
        }
    )
    upload = run(
        "POST",
        "/api/voices/upload",
        body=body,
        headers={"Content-Type": ctype},
        note="upload 1.2s silence wav",
    )
    uploaded_id = None
    if isinstance(upload.get("body"), dict):
        uploaded_id = upload["body"].get("id")

    meta_target = uploaded_id or meta_voice_id
    if meta_target:
        run(
            "POST",
            f"/api/voices/{meta_target}/meta",
            body=json.dumps({}).encode(),
            headers={"Content-Type": "application/json"},
            note="empty meta update (no-op fields)",
        )
    else:
        results.append(skip("POST", "/api/voices/{id}/meta", "no meta-capable voice"))
        print("[SKIP] POST   /api/voices/{id}/meta")

    if uploaded_id:
        jpeg = make_tiny_jpeg()
        av_body, av_ctype = multipart(
            {"file": ("avatar.jpg", jpeg, "image/jpeg")}
        )
        run(
            "POST",
            f"/api/voices/{uploaded_id}/avatar",
            body=av_body,
            headers={"Content-Type": av_ctype},
            note="upload tiny jpeg avatar",
        )
        run("DELETE", f"/api/voices/{uploaded_id}/avatar", note="clear avatar")
        run("DELETE", f"/api/voices/{uploaded_id}", note="cleanup uploaded test voice")
    else:
        results.append(skip("POST", "/api/voices/{id}/avatar", "upload failed"))
        results.append(skip("DELETE", "/api/voices/{id}/avatar", "upload failed"))
        print("[SKIP] POST   /api/voices/{id}/avatar")
        print("[SKIP] DELETE /api/voices/{id}/avatar")

    # ---- synthesize ----
    if voice_id:
        synth_payload = {
            "text": "Sonora API route test.",
            "speakers": [{"name": "Speaker 1", "voice": voice_id}],
        }
        if active_tts:
            synth_payload["engine"] = active_tts
        run(
            "POST",
            "/api/synthesize",
            body=json.dumps(synth_payload).encode(),
            headers={"Content-Type": "application/json"},
            timeout=600,
            note="short TTS wav",
        )
        run(
            "POST",
            "/api/synthesize?response_format=base64",
            body=json.dumps(synth_payload).encode(),
            headers={"Content-Type": "application/json"},
            timeout=600,
            note="short TTS base64 json",
        )
        run(
            "POST",
            "/api/download",
            body=json.dumps(
                {
                    "segments": [
                        {
                            "text": "Sonora join download test.",
                            "voice": voice_id,
                        }
                    ],
                    "silence_gap_ms": 0,
                }
            ).encode(),
            headers={"Content-Type": "application/json"},
            timeout=600,
            note="single-segment join WAV",
        )
    else:
        results.append(skip("POST", "/api/synthesize", "no voice available"))
        print("[SKIP] POST   /api/synthesize")
        results.append(skip("POST", "/api/download", "no voice available"))
        print("[SKIP] POST   /api/download")

    run("POST", "/api/synthesize/cancel")

    # ---- cache ----
    cache_r = run("GET", "/api/cache")
    cache_hash = None
    if isinstance(cache_r.get("body"), dict):
        entries = cache_r["body"].get("entries") or cache_r["body"].get("items") or []
        if isinstance(entries, list) and entries:
            cache_hash = entries[0].get("hash")
    if cache_hash:
        run("GET", f"/api/cache/{cache_hash}/audio")
        if ALLOW_DESTRUCTIVE:
            run("DELETE", f"/api/cache/{cache_hash}")
        else:
            results.append(skip("DELETE", f"/api/cache/{cache_hash}", "destructive; skipped"))
            print(f"[SKIP] DELETE /api/cache/{cache_hash}")
    else:
        results.append(skip("GET", "/api/cache/{hash}/audio", "no cache entries"))
        print("[SKIP] GET    /api/cache/{hash}/audio")
    run("POST", "/api/cache/folder", note="opens OS folder on desktop host")
    if ALLOW_DESTRUCTIVE:
        run("DELETE", "/api/cache")
    else:
        results.append(skip("DELETE", "/api/cache", "clears all cache; skipped"))
        print("[SKIP] DELETE /api/cache")

    # ---- ASR ----
    run("GET", "/api/asr/status")
    asr = run("GET", "/api/asr/engines")
    asr_engines = []
    if isinstance(asr.get("body"), dict):
        asr_engines = asr["body"].get("engines") or []
    active_asr = None
    for e in asr_engines:
        if e.get("active"):
            active_asr = e.get("name")
            break
    if not active_asr and asr_engines:
        active_asr = asr_engines[0].get("name")
    if active_asr:
        run(
            "POST",
            "/api/asr/activate",
            body=json.dumps({"name": active_asr}).encode(),
            headers={"Content-Type": "application/json"},
        )
    run("POST", "/api/asr/warmup", timeout=600)
    run("POST", "/api/asr/transcribe/cancel")

    wav = make_silence_wav(0.8)
    body, ctype = multipart(
        {
            "file": ("silence.wav", wav, "audio/wav"),
            "language": (None, b"en", None),
            "timestamps": (None, b"true", None),
        }
    )
    run(
        "POST",
        "/api/asr/transcribe",
        body=body,
        headers={"Content-Type": ctype},
        timeout=600,
        note="silence wav transcription",
    )
    body2, ctype2 = multipart(
        {
            "file": ("dictate.wav", wav, "audio/wav"),
            "language": (None, b"en", None),
        }
    )
    run(
        "POST",
        "/api/asr/dictate",
        body=body2,
        headers={"Content-Type": ctype2},
        timeout=600,
        note="silence wav dictate",
    )

    # ---- websocket stream (optional lightweight probe) ----
    try:
        import urllib.request  # noqa: F401

        ws_note = "websocket not probed by urllib; use /docs or a WS client"
        results.append(skip("WS", "/api/stream", ws_note))
        print("[SKIP] WS     /api/stream")
    except Exception:
        pass

    # rotate-key is intentionally NOT called — would invalidate user's key mid-session
    results.append(
        skip(
            "POST",
            "/api/access/rotate-key",
            "not called automatically (would rotate your live API key)",
        )
    )
    print("[SKIP] POST   /api/access/rotate-key")

    # summary
    tested = [r for r in results if not r.get("skipped")]
    skipped = [r for r in results if r.get("skipped")]
    passed = [r for r in tested if r.get("ok")]
    failed = [r for r in tested if not r.get("ok")]

    summary = {
        "base_url": BASE,
        "tested_at": datetime.now(timezone.utc).isoformat(),
        "totals": {
            "recorded": len(results),
            "executed": len(tested),
            "passed": len(passed),
            "failed": len(failed),
            "skipped": len(skipped),
        },
        "failed": [
            {"method": r["method"], "path": r["path"], "status": r.get("status"), "note": r.get("note"), "body": r.get("body")}
            for r in failed
        ],
        "skipped": [{"method": r["method"], "path": r["path"], "note": r.get("note")} for r in skipped],
        "passed": [{"method": r["method"], "path": r["path"], "status": r.get("status")} for r in passed],
    }
    (OUT / "_SUMMARY.json").write_text(json.dumps(summary, indent=2), encoding="utf-8")

    lines = [
        f"# API route test summary",
        "",
        f"- Base: `{BASE}`",
        f"- When: `{summary['tested_at']}`",
        f"- Executed: **{len(tested)}** · Passed: **{len(passed)}** · Failed: **{len(failed)}** · Skipped: **{len(skipped)}**",
        "",
        "## Failed",
        "",
    ]
    if not failed:
        lines.append("_None_")
    else:
        for r in failed:
            lines.append(f"- `{r['method']} {r['path']}` → {r.get('status')} — see `{slug(r['method'], r['path'])}.json`")
    lines += ["", "## Skipped", ""]
    for r in skipped:
        lines.append(f"- `{r['method']} {r['path']}` — {r.get('note')}")
    lines += ["", "## Passed", ""]
    for r in passed:
        lines.append(f"- `{r['method']} {r['path']}` → {r.get('status')}")
    (OUT / "_SUMMARY.md").write_text("\n".join(lines) + "\n", encoding="utf-8")

    print()
    print(f"Done. Passed {len(passed)}/{len(tested)} · skipped {len(skipped)}")
    print(f"Summary: {OUT / '_SUMMARY.md'}")
    return 0 if not failed else 1


if __name__ == "__main__":
    # Fix earlier bug: don't double-write access GET oddly
    sys.exit(main())
