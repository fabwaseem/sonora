#!/usr/bin/env python3
"""Build tools/data/voices_catalog.json for all library + engine voices."""

from __future__ import annotations

import argparse
import json
import sys
from pathlib import Path

TOOLS = Path(__file__).resolve().parent
sys.path.insert(0, str(TOOLS))

from lib.voice_sources import build_catalog  # noqa: E402

DEFAULT_OUT = TOOLS / "data" / "voices_catalog.json"


def main(argv: list[str] | None = None) -> int:
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument(
        "-o",
        "--output",
        type=Path,
        default=DEFAULT_OUT,
        help=f"Output JSON path (default: {DEFAULT_OUT})",
    )
    args = p.parse_args(argv)

    catalog = build_catalog()
    args.output.parent.mkdir(parents=True, exist_ok=True)
    args.output.write_text(
        json.dumps(catalog, indent=2, ensure_ascii=False) + "\n",
        encoding="utf-8",
    )
    c = catalog["counts"]
    print(
        f"Wrote {args.output} — total={c['total']} "
        f"by_source={c['by_source']} samples={c['with_sample']} avatars={c['with_avatar']}"
    )
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
