"""E2E dictate probe against the running backend."""
from __future__ import annotations

import io
import json
import math
import struct
import sys
import urllib.error
import urllib.request
import wave


def _wav_bytes(seconds: float = 1.5, sr: int = 16000) -> bytes:
    n = int(sr * seconds)
    frames = bytearray()
    for i in range(n):
        t = i / sr
        sample = 0.35 * math.sin(2 * math.pi * 180 * t)
        sample += 0.08 * math.sin(2 * math.pi * 340 * t)
        sample += 0.02 * math.sin(2 * math.pi * (900 + (i % 17)) * t)
        frames.extend(struct.pack("<h", max(-32767, min(32767, int(sample * 32767)))))
    buf = io.BytesIO()
    with wave.open(buf, "wb") as w:
        w.setnchannels(1)
        w.setsampwidth(2)
        w.setframerate(sr)
        w.writeframes(bytes(frames))
    return buf.getvalue()


def post_dictate(url: str, wav: bytes) -> tuple[int, object]:
    boundary = "----SonoraProbe"
    parts = [
        (
            f"--{boundary}\r\n"
            'Content-Disposition: form-data; name="file"; filename="dictate.wav"\r\n'
            "Content-Type: audio/wav\r\n\r\n"
        ).encode()
        + wav
        + b"\r\n",
        (
            f"--{boundary}\r\n"
            'Content-Disposition: form-data; name="silero_vad"\r\n\r\n'
            "true\r\n"
        ).encode(),
        (
            f"--{boundary}\r\n"
            'Content-Disposition: form-data; name="prompt"\r\n\r\n'
            "Sonora, Whisper\r\n"
        ).encode(),
        f"--{boundary}--\r\n".encode(),
    ]
    body = b"".join(parts)
    req = urllib.request.Request(
        url,
        data=body,
        method="POST",
        headers={"Content-Type": f"multipart/form-data; boundary={boundary}"},
    )
    try:
        with urllib.request.urlopen(req, timeout=180) as resp:
            return resp.status, json.loads(resp.read().decode("utf-8"))
    except urllib.error.HTTPError as exc:
        raw = exc.read().decode("utf-8", errors="replace")
        try:
            return exc.code, json.loads(raw)
        except Exception:
            return exc.code, raw


def main() -> int:
    wav = _wav_bytes()
    failed = False
    for label, url in (
        ("direct", "http://127.0.0.1:8880/api/asr/dictate"),
        ("proxy", "http://localhost:1420/api/asr/dictate"),
    ):
        try:
            status, data = post_dictate(url, wav)
        except Exception as exc:  # noqa: BLE001
            print(f"{label}: FAIL {type(exc).__name__}: {exc}")
            failed = True
            continue
        if isinstance(data, dict):
            err = data.get("detail") or data.get("error")
            print(
                f"{label}: HTTP {status} text={data.get('text')!r} "
                f"ms={data.get('inference_ms')} conf={data.get('confidence')} "
                f"detail={err!r}"
            )
            blob = json.dumps(data).lower()
            if status >= 400 or "tensor" in blob or "typeerror" in blob:
                failed = True
        else:
            print(f"{label}: HTTP {status} body={data!r}")
            failed = True
    return 1 if failed else 0


if __name__ == "__main__":
    raise SystemExit(main())
